package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.removeAgent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.SSLHandshakeException
import kotlin.coroutines.CoroutineContext

/**
 * Regression suite covering Android reconnect bugs and failure diagnostics:
 * - Standby promotion transport handoff (must not close promoted socket)
 * - Foreground/background wakeup race (must not lose wakeup and hang runLoop)
 * - Doze monotonic clock advance (closes stale socket or probes half-open socket on resume)
 * - Route comparison/move cancellation safety (must not deadlock serveLoop)
 * - OkHttpRelaySocket unopened cancellation and I/O error classification
 * - Token refresh failure vs signed-out classification and 4401 retry
 * - Preserving fast relay verdict when a black-hole direct IP times out
 * - Interrupting stalled pre-handshake attempts on networkChanged()/retry()
 * - Recoverable manual retry after OTHER_ACCOUNT vs permanent block after REMOVED
 * - A retry while the loop is ending, and a network change while a dial is starting
 * - Cancellable OkHttp calls and RelayRegionService concurrent refused token tracking
 */
class RemoteChannelReconnectTest {

    internal val testClient = ClientInfo(kind = "android", version = "0.0.4", platform = "android 15", account = "acct_1")

    internal fun testHost(
        hostKey: NoiseKeyPair,
        addresses: List<DirectAddress> = emptyList(),
        relay: HostRelay? = null,
    ): KnownHost = KnownHost(
        name = "Test Mac",
        publicKey = hostKey.publicKey,
        addresses = addresses,
        platform = "darwin",
        version = "0.1.25",
        relay = relay,
    )

    internal fun welcomeJson(
        resumeToken: String? = "resume_tok_1",
        resumedRequest: Int? = null,
        features: List<String> = listOf(STANDBY_FEATURE),
        account: String? = "acct_1",
        relay: HostRelay? = null,
        addresses: List<DirectAddress> = emptyList(),
    ): JsonObject {
        val map = LinkedHashMap<String, JsonElement>()
        map["type"] = JsonPrimitive("welcome")
        map["protocol"] = JsonPrimitive(PROTOCOL_VERSION)
        map["host"] = jsonObj("name" to "Test Mac", "platform" to "darwin", "version" to "0.1.25")
        map["features"] = JsonArray(features.map { JsonPrimitive(it) })
        map["terminal"] = JsonPrimitive(true)
        map["addresses"] = JsonArray(addresses.map { jsonObj("host" to it.host, "port" to it.port) })
        if (relay != null) {
            map["relay"] = jsonObj(
                "id" to relay.id,
                "urls" to JsonArray(relay.urls.map { JsonPrimitive(it) }),
            )
        }
        if (account != null) map["account"] = JsonPrimitive(account)
        if (resumeToken != null) map["resume"] = JsonPrimitive(resumeToken)
        if (resumedRequest != null) map["resumed"] = jsonObj("request" to resumedRequest)
        return JsonObject(map)
    }

    internal suspend fun acceptHostHandshake(
        serverTransport: Transport,
        hostKey: NoiseKeyPair,
        psk: ByteArray? = null,
    ): NoiseChannel {
        val hs = NoiseHandshake(
            pattern = if (psk == null) NoisePattern.IK else NoisePattern.IKpsk1,
            role = NoiseHandshake.Role.Responder { true },
            staticKey = hostKey,
            psk = psk,
        )
        hs.readMessage(serverTransport.receive())
        serverTransport.send(hs.writeMessage())
        return NoiseChannel(hs.split())
    }

    internal fun sendJson(transport: Transport, channel: NoiseChannel, payload: JsonObject) {
        for (frame in channel.seal(NoiseChannel.Message.Json(payload))) {
            transport.send(frame)
        }
    }

    @Test
    fun `padded answers belong to the oldest trial even after it was given up`() {
        val pings = PaddedPings { true }
        val old = CompletableDeferred<Unit>()
        val next = CompletableDeferred<Unit>()
        pings.ask(1) { old.complete(Unit) }
        old.cancel()
        pings.ask(1) { next.complete(Unit) }
        assertFalse(pings.receive(jsonObj("type" to "pong", "pad" to 1)))
        assertTrue(pings.receive(jsonObj("type" to "pong", "pad" to "x")))
        assertFalse(next.isCompleted)
        assertTrue(pings.receive(jsonObj("type" to "pong", "pad" to "y")))
        assertTrue(next.isCompleted)
        assertNull(behindOf(jsonObj("behind" to "20000")))
        assertNull(behindOf(jsonObj("behind" to -1)))
        assertEquals(20_000L, behindOf(jsonObj("behind" to 20_000)))
    }

    @Test
    fun `only the dedicated data hello carries a viewer binding`() {
        val binding = RdRelayBinding("example", 42, "rd_test")
        val hello = helloMessage(testClient, role = HelloRole.DATA, rd = binding)
        assertEquals(JsonPrimitive("data"), hello["role"])
        assertEquals(JsonPrimitive("acct_1"), hello["account"])
        assertEquals(binding.message(), hello["rd"])
        assertTrue(JsonPrimitive(RD_RELAY_FEATURE) in hello["features"] as JsonArray)
        for (role in HelloRole.entries) {
            val ordinary = helloMessage(testClient, role = role)
            assertFalse(ordinary.containsKey("rd"))
            assertFalse(JsonPrimitive(RD_RELAY_FEATURE) in ordinary["features"] as JsonArray)
            val enabled = helloMessage(testClient, role = role, rdRelay = true)
            assertEquals(role == HelloRole.CONTROL, JsonPrimitive(RD_RELAY_FEATURE) in enabled["features"] as JsonArray)
        }
    }

    private suspend fun nextRequest(socket: Transport, peer: NoiseChannel): JsonObject {
        while (true) {
            val frame = (peer.open(socket.receive()) as? NoiseChannel.Message.Json)?.value as? JsonObject ?: continue
            if (frame.str("type") == "request") return frame
            if (frame.str("type") == "ping") sendJson(socket, peer, pongMessage())
        }
    }

    @Test
    fun `a resumed connection must advertise sidebar pins before replaying a session pin`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        val addresses = listOf(DirectAddress("192.0.2.8", 4545))
        val (first, before) = MemoryTransport.pair()
        val (second, after) = MemoryTransport.pair()
        val attempts = AtomicInteger()
        val channel = RemoteChannel(
            host = testHost(hostKey, addresses), client = testClient, deviceKey = { device },
            timing = RemoteChannel.Timing(backoffMs = 30L, maxBackoffMs = 60L),
            connect = { if (attempts.incrementAndGet() == 1) first else second },
        )
        try {
            withTimeout(10_000L) {
                channel.start()
                val initial = acceptHostHandshake(before, hostKey)
                initial.open(before.receive())
                sendJson(before, initial, welcomeJson(addresses = addresses))
                channel.computerLiveConnection.first { it != null }
                val capability = async { channel.request("projects.noProject", jsonObj()) }
                val probe = nextRequest(before, initial)
                sendJson(before, initial, jsonObj(
                    "type" to "response", "id" to probe.int("id")!!, "result" to jsonObj("sidebarPins" to true),
                ))
                capability.await()
                assertTrue(channel.supportsSidebarPins)
                val pending = async {
                    runCatching { channel.request("sessions.pin", jsonObj("sessionId" to "s", "pinned" to true, "scope" to "sidebar")) }
                }
                val pin = nextRequest(before, initial)
                assertEquals("sidebar", pin.obj("params")?.str("scope"))
                before.close()
                val resumed = acceptHostHandshake(after, hostKey)
                resumed.open(after.receive())
                sendJson(after, resumed, welcomeJson(resumedRequest = probe.int("id"), addresses = addresses))
                val compatible = async {
                    channel.request("sessions.pin", jsonObj("sessionId" to "s2", "pinned" to true, "scope" to "project"))
                }
                val next = nextRequest(after, resumed)
                assertEquals("project", next.obj("params")?.str("scope"))
                assertFalse(channel.supportsSidebarPins)
                sendJson(after, resumed, jsonObj("type" to "response", "id" to next.int("id")!!, "result" to true))
                compatible.await()
                assertTrue(pending.await().exceptionOrNull() is HostRpcException)
            }
        } finally {
            channel.stop()
            before.close()
            after.close()
        }
    }

    @Test
    fun `resume waits for read removals and requires confirmation for unread ones`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        val addresses = listOf(DirectAddress("192.0.2.8", 4545))
        val (first, before) = MemoryTransport.pair()
        val (second, after) = MemoryTransport.pair()
        val attempts = AtomicInteger()
        val channel = RemoteChannel(
            host = testHost(hostKey, addresses), client = testClient, deviceKey = { device },
            timing = RemoteChannel.Timing(backoffMs = 30L, maxBackoffMs = 60L),
            connect = { if (attempts.incrementAndGet() == 1) first else second },
        )
        try {
            withTimeout(10_000L) {
                channel.start()
                val initial = acceptHostHandshake(before, hostKey)
                initial.open(before.receive())
                sendJson(before, initial, welcomeJson(addresses = addresses))
                channel.computerLiveConnection.first { it != null }
                val client = HostClient(channel)
                val read = async { client.removeAgent("a", trash = false) }
                val accepted = nextRequest(before, initial)
                assertEquals("settings.removeAgent", accepted.str("method"))
                val unread = async { runCatching { client.removeAgent("b", trash = false) } }
                assertEquals("settings.removeAgent", nextRequest(before, initial).str("method"))
                val answer = async(BatchAnswerScope()) {
                    runCatching { client.respondToPermission("session", "request", "once") }
                }
                assertEquals("permissions.respond", nextRequest(before, initial).str("method"))
                val other = async { channel.request("settings.get", jsonObj()) }
                assertEquals("settings.get", nextRequest(before, initial).str("method"))
                before.close()

                val resumed = acceptHostHandshake(after, hostKey)
                val hello = resumed.open(after.receive()) as NoiseChannel.Message.Json
                assertNotNull(hello.value.obj("resume"))
                val queued = runCatching { client.removeAgent("c", trash = false) }
                assertEquals("stale", (queued.exceptionOrNull() as? HostRpcException)?.code)
                val lastRead = accepted.int("id")!!
                sendJson(after, resumed, welcomeJson(resumedRequest = lastRead, addresses = addresses))
                val replay = nextRequest(after, resumed)
                assertEquals("settings.get", replay.str("method"))
                sendJson(after, resumed, jsonObj("type" to "response", "id" to replay.int("id")!!, "result" to jsonObj()))
                other.await()
                assertEquals("stale", (unread.await().exceptionOrNull() as? HostRpcException)?.code)
                assertEquals("stale", (answer.await().exceptionOrNull() as? HostRpcException)?.code)
                assertFalse(read.isCompleted)
                sendJson(after, resumed, jsonObj("type" to "response", "id" to lastRead))
                read.await()
            }
        } finally {
            channel.stop()
            before.close()
            after.close()
        }
    }

    @Test
    fun `resume does not restore SSH execution after read to exec to read`(): Unit = runBlocking {
        val read = jsonObj("kind" to "ssh", "serverId" to "s", "level" to "read")
        val exec = jsonObj("kind" to "ssh", "serverId" to "s", "level" to "exec")
        val unknown = jsonObj("kind" to "future", "value" to "unchanged")
        fun edit(base: List<JsonObject>, next: List<JsonObject>) = jsonObj(
            "botId" to "b", "baseGrants" to base + unknown, "changes" to jsonObj("grants" to next + unknown),
        )
        checkResumedEdits(
            "bots.update",
            listOf(edit(listOf(read), listOf(exec)), edit(emptyList(), listOf(read))),
            edit(listOf(exec), listOf(read)),
        )
    }

    @Test
    fun `resume does not enable an account after disabled to enabled to disabled`(): Unit = runBlocking {
        fun edit(disabled: List<String>) = jsonObj(
            "disabledAgentIds" to listOf("codex"), "patch" to jsonObj("disabledAgents" to disabled),
        )
        checkResumedEdits("settings.update", listOf(edit(listOf("other"))), edit(listOf("other", "codex")))
    }

    internal suspend fun checkResumedEdits(method: String, widening: List<JsonObject>, tightening: JsonObject) {
        val hostKey = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        val addresses = listOf(DirectAddress("192.0.2.8", 4545))
        val (first, before) = MemoryTransport.pair()
        val (second, after) = MemoryTransport.pair()
        val attempts = AtomicInteger()
        val channel = RemoteChannel(
            host = testHost(hostKey, addresses), client = testClient, deviceKey = { device },
            timing = RemoteChannel.Timing(backoffMs = 30L, maxBackoffMs = 60L),
            connect = { if (attempts.incrementAndGet() == 1) first else second },
        )
        try {
            withTimeout(10_000L) {
                channel.start()
                val initial = acceptHostHandshake(before, hostKey)
                initial.open(before.receive())
                sendJson(before, initial, welcomeJson(addresses = addresses))
                channel.computerLiveConnection.first { it != null }
                val read = async { channel.request(method, widening.first()) }
                val lastRead = nextRequest(before, initial).int("id")!!
                val pending = widening.map { edit ->
                    val call = async { runCatching { channel.request(method, edit) } }
                    assertEquals(edit, nextRequest(before, initial).obj("params"))
                    call
                }
                val narrow = async { channel.request(method, tightening) }
                assertEquals(tightening, nextRequest(before, initial).obj("params"))
                before.close()

                // The host accepted the first change and another device reversed it before resume.
                val resumed = acceptHostHandshake(after, hostKey)
                resumed.open(after.receive())
                val queued = async(start = CoroutineStart.UNDISPATCHED) {
                    runCatching { channel.request(method, widening.first()) }
                }
                sendJson(after, resumed, welcomeJson(resumedRequest = lastRead, addresses = addresses))
                val replay = nextRequest(after, resumed)
                assertEquals(tightening, replay.obj("params"))
                assertEquals("stale", (queued.await().exceptionOrNull() as? HostRpcException)?.code)
                sendJson(after, resumed, jsonObj("type" to "response", "id" to replay.int("id")!!, "result" to true))
                narrow.await()
                pending.forEach { assertEquals("stale", (it.await().exceptionOrNull() as? HostRpcException)?.code) }
                assertFalse(read.isCompleted)
                sendJson(after, resumed, jsonObj("type" to "response", "id" to lastRead, "result" to true))
                read.await()
            }
        } finally {
            channel.stop()
            before.close()
            after.close()
        }
    }

    @Test
    fun retryReplayKeepsTheDisplayedFailure(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        val addresses = listOf(DirectAddress("192.0.2.8", 4545))
        val (first, before) = MemoryTransport.pair()
        val (second, after) = MemoryTransport.pair()
        val attempts = AtomicInteger()
        val channel = RemoteChannel(
            host = testHost(hostKey, addresses), client = testClient, deviceKey = { device },
            timing = RemoteChannel.Timing(backoffMs = 30L, maxBackoffMs = 60L),
            connect = { if (attempts.incrementAndGet() == 1) first else second },
        )
        try {
            withTimeout(10_000L) {
                channel.start()
                val initial = acceptHostHandshake(before, hostKey)
                initial.open(before.receive())
                sendJson(before, initial, welcomeJson(addresses = addresses))
                channel.computerLiveConnection.first { it != null }
                val pending = async {
                    HostClient(channel).retry(
                        "s", HostClient.RetrySwitchAgent("backup"), HostClient.RetryTarget("n", "turn-a"),
                    )
                }
                val sent = nextRequest(before, initial)
                before.close()
                val resumed = acceptHostHandshake(after, hostKey)
                val hello = resumed.open(after.receive()) as NoiseChannel.Message.Json
                assertNotNull(hello.value.obj("resume"))
                sendJson(after, resumed, welcomeJson(resumedRequest = 0, addresses = addresses))
                val replay = nextRequest(after, resumed)
                assertEquals("sessions.retry", replay.str("method"))
                assertEquals(sent.obj("params"), replay.obj("params"))
                assertEquals(jsonObj("noticeId" to "n", "turnId" to "turn-a"), replay.obj("params")?.obj("failure"))
                assertEquals("backup", replay.obj("params")?.obj("switchAgent")?.str("agentId"))
                sendJson(after, resumed, jsonObj("type" to "response", "id" to replay.int("id")!!, "result" to "skipped"))
                assertFalse(pending.await())
            }
        } finally {
            channel.stop()
            before.close()
            after.close()
        }
    }

    @Test
    fun `a desktop node choice belongs to one control connection`(): Unit = runBlocking {
        var saved: String? = null
        val consent = RdNodeConsent("account-service", { saved }, { saved = it })
        val fixture = RdTestCatalog("acct_1", consent = consent).apply { secondLoad = 1 }
        val service = fixture.service
        val hostKey = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        val addresses = listOf(DirectAddress("192.0.2.8", 4545))
        val (first, before) = MemoryTransport.pair()
        val (second, after) = MemoryTransport.pair()
        val attempts = AtomicInteger()
        val channel = RemoteChannel(
            host = testHost(hostKey, addresses),
            client = testClient,
            deviceKey = { device },
            timing = RemoteChannel.Timing(backoffMs = 30L, maxBackoffMs = 60L),
            connect = { if (attempts.incrementAndGet() == 1) first else second },
        )
        try {
            withTimeout(10_000L) {
                service.setActive(true)
                checkNotNull(service.rdGrant())
                val original = checkNotNull(service.desktopNode(fixture.id))
                val target = checkNotNull(service.desktopNode(fixture.secondId))
                val grant = checkNotNull(service.rdGrant(last = target))
                val features = listOf(DATA_LANE_FEATURE, RD_RELAY_FEATURE)
                channel.start()
                val initial = acceptHostHandshake(before, hostKey)
                initial.open(before.receive())
                sendJson(before, initial, welcomeJson(features = features, addresses = addresses))
                val sessions = channel.computerLiveConnection
                val connected = sessions.first { it != null }
                assertTrue(service.confirmDesktopSwitch(original, "en", { true }) { true })
                val previous = checkNotNull(saved)
                val choice = RdNodeSwitch(sessions)
                val pending = async(start = CoroutineStart.UNDISPATCHED) {
                    service.confirmDesktopSwitch(target, "en", choice::isCurrent) {
                        before.close()
                        sessions.first { it != null && it != connected }
                        true
                    }
                }
                val resumed = acceptHostHandshake(after, hostKey)
                val hello = resumed.open(after.receive()) as NoiseChannel.Message.Json
                assertNotNull(hello.value.obj("resume"))
                sendJson(after, resumed, welcomeJson(
                    resumeToken = "next", resumedRequest = 0, features = features, addresses = addresses,
                ))
                val prepared = AtomicInteger()
                val binding = RdRelayBinding(grant.id, grant.generation, "rd_choice")
                val host = launch {
                    while (true) {
                        val message = (resumed.open(after.receive()) as? NoiseChannel.Message.Json)?.value
                        when (message.str("type")) {
                            "ping" -> sendJson(after, resumed, pongMessage())
                            "rd.prepare" -> {
                                prepared.incrementAndGet()
                                sendJson(after, resumed, binding.message("rd.prepared"))
                            }
                        }
                    }
                }
                try {
                    suspend fun prepare() {
                        val current = checkNotNull(channel.dataLaneContext().rdSession)
                        assertNull(channel.prepareRdRelay(binding, current) {})
                    }
                    val approved = pending.await()
                    if (approved) prepare()
                    assertFalse(approved)
                    assertEquals(previous, saved)
                    assertEquals(0, prepared.get())
                    val fresh = RdNodeSwitch(sessions)
                    assertTrue(service.confirmDesktopSwitch(target, "en", fresh::isCurrent) { true })
                    assertTrue(consent.approved(fixture.account, grant))
                    prepare()
                    assertEquals(1, prepared.get())
                } finally {
                    host.cancel()
                }
            }
        } finally {
            channel.stop()
            before.close()
            after.close()
            service.close()
        }
    }

    @Test
    fun `viewer preparation is bound to its control socket and never carries credentials`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val (client, server) = MemoryTransport.pair()
        val channel = RemoteChannel(
            host = testHost(hostKey, listOf(DirectAddress("192.0.2.8", 4545))),
            client = testClient,
            deviceKey = { deviceKey },
            connect = { client },
        )
        try {
            withTimeout(10_000L) {
                channel.start()
                val wire = acceptHostHandshake(server, hostKey)
                val hello = (wire.open(server.receive()) as NoiseChannel.Message.Json).value as JsonObject
                assertTrue(JsonPrimitive(RD_RELAY_FEATURE) in hello["features"] as JsonArray)
                sendJson(server, wire, welcomeJson(features = listOf(DATA_LANE_FEATURE, RD_RELAY_FEATURE)))
                channel.connectionState.first { it == ConnectionState.Online }
                val session = requireNotNull(channel.dataLaneContext().rdSession)
                val lost = CompletableDeferred<Unit>()
                val binding = RdRelayBinding("example", 42, "rd_one")
                suspend fun next(): JsonObject {
                    while (true) {
                        val value = (wire.open(server.receive()) as NoiseChannel.Message.Json).value
                        if (value.str("type")?.startsWith("rd.") == true) return value as JsonObject
                    }
                }
                assertEquals("failed", channel.prepareRdRelay(binding, Any()) {})
                val first = async { channel.prepareRdRelay(binding, session) { lost.complete(Unit) } }
                assertEquals(jsonObj("type" to "rd.prepare", "viewerId" to "rd_one",
                    "regionId" to "example", "generation" to 42), next())
                assertEquals("failed", channel.prepareRdRelay(binding, session) {})
                val prepared = binding.message("rd.prepared")
                for (wrong in listOf(
                    binding.copy(generation = 43).message("rd.prepared"),
                    binding.copy(regionId = "other").message("rd.prepared"),
                    binding.copy(viewerId = "other").message("rd.prepared"),
                    JsonObject(prepared + ("generation" to JsonPrimitive("42"))),
                    JsonObject(prepared + ("reason" to JsonPrimitive("unknown"))),
                )) sendJson(server, wire, wrong)
                sendJson(server, wire, JsonObject(prepared + ("reason" to JsonPrimitive("account-limit"))))
                assertEquals("account-limit", first.await())
                assertEquals(binding.message("rd.cancel"), next())
                assertFalse(channel.isRdRelayActive(binding))

                val second = binding.copy(viewerId = "rd_two")
                val pending = async { channel.prepareRdRelay(second, session) { lost.complete(Unit) } }
                assertEquals(second.message("rd.prepare"), next())
                pending.cancel()
                pending.join()
                assertEquals(second.message("rd.cancel"), next())
                assertFalse(lost.isCompleted)

                val third = binding.copy(viewerId = "rd_three")
                val live = async { channel.prepareRdRelay(third, session) { lost.complete(Unit) } }
                assertEquals(third.message("rd.prepare"), next())
                sendJson(server, wire, third.message("rd.prepared"))
                assertNull(live.await())
                assertTrue(channel.isRdRelayActive(third))
                channel.stop()
                lost.await()
                assertFalse(channel.isRdRelayActive(third))
            }
        } finally {
            channel.stop()
            server.close()
        }
    }

    @Test
    fun `only a capable pair with two current views can open the scoped desktop socket`() = runBlocking {
        // Each side independently has the capability bit and a visible signed marker.
        for (host in 0..3) for (viewer in 0..3) {
            exerciseViewer(host, viewer)
        }
    }

    @Test
    fun `sign out and marker withdrawal end a live viewer without ending control`() = runBlocking {
        exerciseViewer(3, 3, consent = false, multiple = true)
        exerciseViewer(3, 3) { it.service.setActive(false) }
        exerciseViewer(3, 3) {
            it.marked = false
            it.serial++
            assertNull(it.service.rdGrant())
        }
    }

    @Test
    fun `load changes after consent do not move the prepared viewer to a different node`() = runBlocking {
        exerciseViewer(3, 3, multiple = true) {
            assertEquals(it.secondId, it.service.rdGrant()?.id)
            it.marked = false
            it.serial++
            assertEquals(it.secondId, it.service.rdGrant()?.id)
        }
    }

    /** The answer may take a while, and a session that moved meanwhile would end the desktop with it. */
    @Test
    fun `the session keeps its path while somebody is asked about the node of a desktop`(): Unit = runBlocking {
        val fixture = RdTestCatalog("acct_1")
        val service = fixture.service
        val hostKey = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        val (client, control) = MemoryTransport.pair()
        val relay = HostRelay("a".repeat(26), listOf(service.main))
        val addresses = listOf(DirectAddress("192.0.2.10", 4545))
        val dials = AtomicInteger()
        val channel = RemoteChannel(
            host = testHost(hostKey, addresses, relay),
            client = testClient,
            deviceKey = { device },
            // None but those asked for here.
            timing = RemoteChannel.Timing(compareAfterMs = 60_000L),
            connect = {
                dials.incrementAndGet()
                throw IOException("Not on this network")
            },
            relay = RemoteChannel.RelayAccess(
                main = service.main,
                regions = service,
                token = { service.token(it) },
                open = { _, _ -> MemoryRelaySocket(client) },
            ),
        )
        try {
            withTimeout(10_000L) {
                service.setActive(true)
                channel.start()
                val wire = acceptHostHandshake(control, hostKey)
                wire.open(control.receive())
                val features = listOf(DATA_LANE_FEATURE, RD_RELAY_FEATURE)
                sendJson(control, wire, welcomeJson(features = features, addresses = addresses, relay = relay))
                channel.connectionState.first { it == ConnectionState.Online }
                val host = launch {
                    while (true) {
                        val message = (wire.open(control.receive()) as? NoiseChannel.Message.Json)?.value
                        if (message.str("type") == "ping") sendJson(control, wire, pongMessage())
                    }
                }
                val connected = dials.get()
                channel.comparePaths()
                assertEquals(connected + 1, dials.get())

                var asked = 0
                var answered = 0
                val request = RdRelayRequest("rd_asked", {
                    asked = dials.get()
                    channel.comparePaths()
                    answered = dials.get()
                    false
                }) {}
                val declined = runCatching { ClientDataLane.dial(via = channel, rd = request) }.exceptionOrNull()
                assertEquals(DataLaneAttempts.Relay.DECLINED, (declined as? HostRpcException)?.dataLaneAttempts?.relay)
                assertTrue(asked > connected)
                assertEquals(asked, answered)
                // The comparison was only put off.
                while (dials.get() == answered) delay(5)
                host.cancel()
            }
        } finally {
            channel.stop()
            control.close()
            service.close()
        }
    }

    @Test
    fun `losing the session while waiting for rd prepared is a cut before the first picture`() = runBlocking {
        exerciseViewer(host = 3, viewer = 3, cutDuringPrepare = true)
    }

    private suspend fun exerciseViewer(
        host: Int,
        viewer: Int,
        consent: Boolean = true,
        multiple: Boolean = false,
        cutDuringPrepare: Boolean = false,
        revoke: suspend (RdTestCatalog) -> Unit = { it.service.setOfficialOnly(true) },
    ): Unit = withTimeout(10_000L) {
        val fixture = RdTestCatalog("acct_1")
        if (multiple) fixture.secondLoad = 50
        val service = fixture.service
        if (!consent) {
            fixture.load = 100
            service.setPreference(RelayPreference.Official(fixture.id))
        }
        fixture.marked = viewer and 1 != 0
        val hostKey = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        val (client, control) = MemoryTransport.pair()
        val (data, server) = MemoryTransport.pair()
        val direct = AtomicBoolean(true)
        val opened = AtomicInteger()
        val prepared = AtomicInteger()
        val probes = AtomicInteger()
        val relay = HostRelay("a".repeat(26), listOf(service.main))
        val channel = RemoteChannel(
            host = testHost(hostKey, listOf(DirectAddress("192.0.2.10", 4545))),
            client = testClient,
            deviceKey = { device },
            connect = {
                if (!direct.getAndSet(false)) throw IOException("No second direct connection")
                client
            },
            relay = RemoteChannel.RelayAccess(
                main = service.main,
                regions = service,
                token = { service.token(it) },
                open = { _, _ -> error("No ordinary cloud data socket expected") },
                rdProbe = { _, _ -> probes.incrementAndGet(); true },
                rdOpen = { url, _ ->
                    val origin = fixture.dedicated.replaceFirst("https:", "wss:")
                    assertEquals("$origin/v1/rd/hosts/${relay.id}/connect", url)
                    opened.incrementAndGet()
                    MemoryRelaySocket(data)
                },
            ),
        )
        try {
            service.setActive(true)
            channel.start()
            val wire = acceptHostHandshake(control, hostKey)
            wire.open(control.receive())
            val features = listOfNotNull(DATA_LANE_FEATURE, RD_RELAY_FEATURE.takeIf { host and 2 != 0 })
            sendJson(control, wire, welcomeJson(features = features, relay = relay))
            channel.connectionState.first { it == ConnectionState.Online }
            if (cutDuringPrepare) {
                val session = RemoteDesktopBinarySession.open(channel, RemoteDesktopBinaryOpenParams(confirmRdRelay = { true }))
                try {
                    while (true) {
                        val message = (wire.open(control.receive()) as? NoiseChannel.Message.Json)?.value ?: continue
                        if (message.str("type") == "rd.prepare") break
                    }
                    control.close()
                    val events = mutableListOf<RemoteDesktopBinaryInbound>()
                    for (event in session.events) events += event
                    assertEquals(RemoteDesktopBinaryInbound.Closed(null, true, null), events.last())
                    assertFalse(events.any { it is RemoteDesktopBinaryInbound.Error })
                    assertEquals(0, opened.get())
                } finally {
                    session.close()
                }
                return@withTimeout
            }
            val binding = RdRelayBinding(fixture.id, fixture.generation, "rd_matrix")
            val replies = launch {
                while (true) {
                    val msg = (wire.open(control.receive()) as? NoiseChannel.Message.Json)?.value ?: continue
                    if (msg.str("type") == "rd.prepare") {
                        assertEquals(binding.message("rd.prepare"), msg)
                        prepared.incrementAndGet()
                        val reply = binding.message("rd.prepared")
                        sendJson(control, wire, if (host and 1 != 0) reply else
                            JsonObject(reply + ("reason" to JsonPrimitive("unavailable"))))
                    }
                }
            }
            val dataHost = launch {
                val ch = acceptHostHandshake(server, hostKey)
                val hello = (ch.open(server.receive()) as NoiseChannel.Message.Json).value
                assertEquals(binding.message(), hello.obj("rd"))
                sendJson(server, ch, welcomeJson(features = features))
            }
            val lost = CompletableDeferred<HostRpcException>()
            val request = RdRelayRequest(binding.viewerId, { name ->
                if (!consent) assertEquals(fixture.name, name)
                assertEquals(0, probes.get())
                assertEquals(0, prepared.get())
                assertEquals(0, opened.get())
                if (multiple) fixture.load = 100
                consent
            }) { lost.complete(it) }
            val lane = try {
                ClientDataLane.dial(via = channel, rd = request.takeIf { viewer and 2 != 0 })
            } catch (error: HostRpcException) {
                if (!consent) assertEquals(DataLaneAttempts.Relay.DECLINED, error.dataLaneAttempts?.relay)
                null
            }
            val expected = consent && viewer == 3 && host == 3
            assertEquals(if (consent && viewer == 3 && host and 2 != 0) 1 else 0, prepared.get(), "host=$host viewer=$viewer")
            assertEquals(if (expected) 1 else 0, probes.get())
            assertEquals(if (expected) 1 else 0, opened.get(), "host=$host viewer=$viewer")
            assertEquals(if (expected) DataLaneRouteKind.RD_RELAY else null, lane?.routeKind)
            if (lane != null) {
                revoke(fixture)
                val attempts = requireNotNull(lost.await().dataLaneAttempts)
                assertEquals(DataLaneAttempts.Direct.UNREACHABLE, attempts.direct)
                assertEquals(DataLaneAttempts.P2p.UNSUPPORTED, attempts.p2p)
                assertEquals(fixture.name, attempts.nodeName)
                while (!lane.isClosed) delay(5)
            }
            assertEquals(ConnectionState.Online, channel.connectionState.value)
            replies.cancel()
            dataHost.cancel()
            replies.join()
            dataHost.join()
        } finally {
            channel.stop()
            control.close()
            server.close()
            service.close()
        }
    }

    internal class MemoryRelaySocket(
        private val mem: MemoryTransport,
        private val closeOnReceive: RelaySocketClosedException? = null,
        private val openError: Throwable? = null,
        private val openDelayMs: Long = 0L,
    ) : RelaySocket {
        private var joinedSent = false
        val closed = AtomicBoolean(false)

        override suspend fun open() {
            if (openDelayMs > 0L) delay(openDelayMs)
            openError?.let { throw it }
        }

        override fun send(message: RelaySocketMessage) {
            if (message is RelaySocketMessage.Data) {
                mem.send(message.data)
            }
        }

        override suspend fun receive(): RelaySocketMessage {
            closeOnReceive?.let { throw it }
            if (!joinedSent) {
                joinedSent = true
                return RelaySocketMessage.Text("""{"type":"joined"}""")
            }
            return try {
                RelaySocketMessage.Data(mem.receive())
            } catch (_: Throwable) {
                throw RelaySocketClosedException(1000)
            }
        }

        override suspend fun drained(below: Int) = mem.drained(below)

        override fun close() {
            closed.set(true)
            mem.close()
        }
    }

    /** A connection that the host has made the standby, and calls [onStanding] as it reads that. */
    private suspend fun standby(
        clientMem: MemoryTransport,
        serverMem: MemoryTransport,
        onStanding: () -> Unit = {},
    ): Pair<AsideConnection, NoiseChannel> = coroutineScope {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val handoff = HandoffTransport(clientMem)

        val serverDeferred = async(Dispatchers.Default) {
            acceptHostHandshake(serverMem, hostKey)
        }
        val hs = NoiseHandshake(
            pattern = NoisePattern.IK,
            role = NoiseHandshake.Role.Initiator(hostKey.publicKey),
            staticKey = deviceKey,
        )
        handoff.send(hs.writeMessage())
        hs.readMessage(handoff.receive())
        val clientChannel = NoiseChannel(hs.split())
        val serverChannel = serverDeferred.await()

        val standing = CompletableDeferred<Unit>()
        val aside = AsideConnection(
            transport = handoff,
            channel = clientChannel,
            reach = HostReach.Relay(Relay.MAIN, null),
            quietMs = 10_000L,
            answerMs = 5_000L,
        ) { _, event ->
            if (event is AsideConnection.Event.StandingBy) {
                standing.complete(Unit)
                onStanding()
            }
        }

        sendJson(serverMem, serverChannel, jsonObj("type" to "standby"))
        withTimeout(15_000L) { standing.await() }
        assertTrue(aside.isStanding)
        aside to serverChannel
    }

    @Test
    fun `AsideConnection promote does not wait for the host while its reader is busy`(): Unit = runBlocking {
        val (clientMem, serverMem) = MemoryTransport.pair()
        val goOn = CountDownLatch(1)
        val (aside, serverChannel) = standby(clientMem, serverMem) { goOn.await() }

        // Undispatched, so it has let the reader go by the time the reader looks for the next message.
        val promoting = async(start = CoroutineStart.UNDISPATCHED) { aside.promote(received = 3) }
        goOn.countDown()
        val (transport, channel) = withTimeout(5_000L) { promoting.await() }!!

        // And the next message goes to whoever took the connection over.
        sendJson(serverMem, serverChannel, welcomeJson(resumeToken = "resume_tok_2", resumedRequest = 0))
        val message = channel.open(withTimeout(15_000L) { transport.receive() }) as NoiseChannel.Message.Json
        assertEquals("welcome", message.value.str("type"))

        transport.close()
        serverMem.close()
    }

    @Test
    fun `AsideConnection promote keeps HandoffTransport open and preserves frame order`(): Unit = runBlocking {
        val (clientMem, serverMem) = MemoryTransport.pair()
        val (aside, serverChannel) = standby(clientMem, serverMem)

        val promoted = aside.promote(received = 3)
        assertNotNull(promoted, "promote() must return the live HandoffTransport and NoiseChannel")
        val (promotedTransport, promotedChannel) = promoted!!
        assertFalse(clientMem.isClosed, "Promoting standby must never close the underlying transport")

        // Server receives standby.promote and responds with pong + welcome on the same connection.
        val promoteFrame = withTimeout(15_000L) { serverMem.receive() }
        val promoteMsg = serverChannel.open(promoteFrame) as NoiseChannel.Message.Json
        assertEquals("standby.promote", promoteMsg.value.str("type"))
        assertEquals(3, promoteMsg.value.int("received"))

        sendJson(serverMem, serverChannel, pongMessage())
        sendJson(serverMem, serverChannel, welcomeJson(resumeToken = "resume_tok_2", resumedRequest = 0))

        val firstMsg = promotedChannel.open(withTimeout(15_000L) { promotedTransport.receive() }) as NoiseChannel.Message.Json
        val secondMsg = promotedChannel.open(withTimeout(15_000L) { promotedTransport.receive() }) as NoiseChannel.Message.Json
        assertEquals("pong", firstMsg.value.str("type"))
        assertEquals("welcome", secondMsg.value.str("type"))
        assertEquals("resume_tok_2", Welcome.fromJson(secondMsg.value)?.resume)

        promotedTransport.close()
        serverMem.close()
    }

    @Test
    fun `RemoteChannel seamlessly promotes standby relay after brief direct disconnect and serves RPC`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val relayId = Relay.hostId(hostKey.publicKey)
        val hostRelay = HostRelay(id = relayId, urls = listOf(Relay.MAIN))
        val directAddr = DirectAddress("192.168.1.50", 42420)
        val host = testHost(
            hostKey = hostKey,
            addresses = listOf(directAddr),
            relay = hostRelay,
        )

        val directServerRef = CompletableDeferred<Pair<MemoryTransport, NoiseChannel>>()
        val directOnline = AtomicBoolean(false)
        val standbyReady = CompletableDeferred<Unit>()
        val directAllow = AtomicBoolean(true)

        val serverJob = launch(Dispatchers.Default) {
            val (directServer, directCh) = directServerRef.await()
            val helloMsg = directCh.open(directServer.receive()) as NoiseChannel.Message.Json
            assertEquals("hello", helloMsg.value.str("type"))
            sendJson(directServer, directCh, welcomeJson(resumeToken = "tok_initial", relay = hostRelay))
        }

        val relaySocketsOpened = AtomicInteger(0)
        val relayServerJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())
        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            relay = RemoteChannel.RelayAccess(
                token = { "relay_tok" },
                open = { _, _ ->
                    relaySocketsOpened.incrementAndGet()
                    val (cMem, sMem) = MemoryTransport.pair()
                    val job = launch(Dispatchers.Default) {
                        try {
                            val ch = acceptHostHandshake(sMem, hostKey)
                            val first = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            if (first.value.str("standby") == "join") {
                                sendJson(sMem, ch, jsonObj("type" to "standby"))
                                standbyReady.complete(Unit)
                                while (true) {
                                    val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                                    when (msg.value.str("type")) {
                                        "standby.promote" -> {
                                            sendJson(
                                                sMem,
                                                ch,
                                                welcomeJson(
                                                    resumeToken = "tok_promoted",
                                                    resumedRequest = 0,
                                                    relay = hostRelay,
                                                ),
                                            )
                                        }
                                        "request" -> {
                                            val id = msg.value.int("id")!!
                                            sendJson(
                                                sMem,
                                                ch,
                                                jsonObj("type" to "response", "id" to id, "result" to jsonObj("ok" to true)),
                                            )
                                        }
                                        "ping" -> sendJson(sMem, ch, pongMessage())
                                    }
                                }
                            }
                        } catch (_: Throwable) {
                        }
                    }
                    relayServerJobs.add(job)
                    // Delay initial relay race slightly so direct LAN deterministically wins first,
                    // then subsequent standby join opens immediately.
                    MemoryRelaySocket(cMem, openDelayMs = if (directOnline.get()) 0L else 120L)
                },
            ),
            timing = RemoteChannel.Timing(
                attemptMs = 2_000L,
                reconnectingMs = 1_500L,
                backoffMs = 50L,
                maxBackoffMs = 200L,
            ),
            connect = {
                if (!directAllow.get()) throw IOException("direct down")
                val (cMem, sMem) = MemoryTransport.pair()
                launch(Dispatchers.Default) {
                    val ch = acceptHostHandshake(sMem, hostKey)
                    directServerRef.complete(sMem to ch)
                }
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(15_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            directOnline.set(true)
            assertTrue(channel.reachState.value is HostReach.Direct)
            serverJob.join()
            withTimeout(15_000L) { standbyReady.await() }
            // Wait until RemoteChannel has registered the standby connection.
            withTimeout(15_000L) {
                while (!channel.hasStandby) delay(10L)
            }

            // Simulate a brief direct-LAN drop while direct is unavailable; standby must take over.
            directAllow.set(false)
            directServerRef.await().first.close()

            withTimeout(15_000L) { channel.reachState.first { it is HostReach.Relay } }
            assertEquals(ConnectionState.Online, channel.connectionState.value)

            val rpcResp = withTimeout(15_000L) { channel.request("test.ping", jsonObj()) }
            assertEquals(true, (rpcResp as? JsonObject)?.get("ok")?.let { it.toString() == "true" })
        } finally {
            channel.stop()
            relayServerJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `rapid foreground-background transitions never lose wakeup and reconnect cleanly`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val directAddr = DirectAddress("192.168.1.51", 42420)
        val host = testHost(hostKey = hostKey, addresses = listOf(directAddr))

        val allowConnect = AtomicBoolean(false)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())
        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(
                attemptMs = 400L,
                backoffMs = 30L,
                maxBackoffMs = 60L,
            ),
            connect = {
                if (!allowConnect.get()) throw IOException("offline")
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson(resumeToken = "tok_fg"))
                        while (true) {
                            val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            if (msg.value.str("type") == "ping") sendJson(sMem, ch, pongMessage())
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
            // Rapidly toggle background/foreground across many cycles while disconnected to stress
            // the sleepInterruptible wakeGeneration check against lost wakeups.
            repeat(25) {
                channel.setForeground(false)
                delay(2L)
                channel.setForeground(true)
            }
            allowConnect.set(true)
            channel.setForeground(false)
            channel.setForeground(true)

            withTimeout(15_000L) {
                channel.connectionState.first { it is ConnectionState.Online }
            }
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `Doze clock advance probes live socket without teardown and replaces half-open sockets on foreground`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val directAddr = DirectAddress("192.168.1.52", 42420)
        val host = testHost(hostKey = hostKey, addresses = listOf(directAddr))
        val monoClock = AtomicLong(1_000L)
        val answerMs = 150L
        val connectionCount = AtomicInteger(0)
        val answerPings = AtomicBoolean(true)
        val answeredOnFirst = AtomicInteger(0)
        val healthyProbeAnswered = CompletableDeferred<Unit>()
        val staleDozePingReceived = CompletableDeferred<Unit>()
        val briefPingReceived = CompletableDeferred<Unit>()
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(
                attemptMs = 1_500L,
                backoffMs = 30L,
                maxBackoffMs = 60L,
                hostSilenceMs = 20_000L,
                waitingQuietMs = 2_000L,
                quietMs = 10_000L,
                answerMs = answerMs,
                waitingAnswerMs = answerMs,
            ),
            nowMonotonicMs = { monoClock.get() },
            connect = {
                val idx = connectionCount.incrementAndGet()
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        val hello = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                        val resumed = if (hello.value.obj("resume") != null) 0 else null
                        sendJson(sMem, ch, welcomeJson(resumeToken = "tok_$idx", resumedRequest = resumed))
                        while (true) {
                            val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            when (msg.value.str("type")) {
                                "ping" -> {
                                    if (idx == 1 && answerPings.get()) {
                                        sendJson(sMem, ch, pongMessage())
                                        // The first ping only checks the handshake.
                                        if (answeredOnFirst.incrementAndGet() == 2) healthyProbeAnswered.complete(Unit)
                                    } else if (idx == 1 && !answerPings.get()) {
                                        staleDozePingReceived.complete(Unit)
                                    } else if (answerPings.get()) {
                                        sendJson(sMem, ch, pongMessage())
                                    } else if (idx == 2) {
                                        briefPingReceived.complete(Unit)
                                    }
                                }
                                "request" -> {
                                    val wireId = msg.value.int("id")!!
                                    sendJson(
                                        sMem,
                                        ch,
                                        jsonObj(
                                            "type" to "response",
                                            "id" to wireId,
                                            "result" to jsonObj("conn" to idx),
                                        ),
                                    )
                                }
                            }
                        }
                    } catch (e: TransportException) {
                        if (e.reason != TransportException.Reason.CLOSED) throw e
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        suspend fun awaitConnection(index: Int) {
            withTimeout(15_000L) {
                // A quiet reconnect can stay Online throughout the next handshake.
                channel.welcomeState.first { it?.resume == "tok_$index" }
                channel.connectionState.first { it is ConnectionState.Online }
            }
            assertEquals(index, connectionCount.get())
        }

        try {
            channel.start()
            withTimeout(15_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            assertEquals(1, withTimeout(5_000L) { channel.request("probe", jsonObj()).int("conn") })
            assertEquals(1, connectionCount.get())

            // Case A1: Silence exceeds hostSilenceMs (20s), but the peer is healthy and answers
            // the fast foreground ping -> returning to foreground must NOT tear down connection #1.
            channel.setForeground(false)
            monoClock.addAndGet(25_000L)
            channel.setForeground(true)
            withTimeout(15_000L) { healthyProbeAnswered.await() }
            // Round-trip an RPC to guarantee serveLoop() processed the pong on connection #1.
            assertEquals(1, withTimeout(5_000L) { channel.request("probe", jsonObj()).int("conn") })
            assertEquals(1, connectionCount.get())
            assertEquals(ConnectionState.Online, channel.connectionState.value)

            // Case A2: Silence exceeds hostSilenceMs (20s) on a silent/half-open peer -> fast ping
            // probe times out in waitingAnswerMs (150ms) and opens connection #2.
            answerPings.set(false)
            channel.setForeground(false)
            monoClock.addAndGet(25_000L)
            channel.setForeground(true)

            withTimeout(15_000L) { staleDozePingReceived.await() }
            monoClock.addAndGet(200L)
            answerPings.set(true)
            withTimeout(15_000L) {
                while (connectionCount.get() < 2) delay(15L)
                // Verify connection #2 completed welcome & installed session (not quiet-Online from #1).
                assertEquals(2, channel.request("probe", jsonObj()).int("conn"))
                channel.connectionState.first { it is ConnectionState.Online }
            }

            // Case B: Brief background (5s >= waitingQuietMs, < hostSilenceMs) with a half-open
            // peer that stops answering pings -> foreground immediately pings, times out in
            // answerMs (150ms), and opens fresh connection #3.
            answerPings.set(false)
            channel.setForeground(false)
            monoClock.addAndGet(5_000L)
            channel.setForeground(true)

            withTimeout(15_000L) { briefPingReceived.await() }
            monoClock.addAndGet(200L)
            answerPings.set(true)
            withTimeout(15_000L) {
                while (connectionCount.get() < 3) delay(15L)
                assertEquals(3, channel.request("probe", jsonObj()).int("conn"))
                channel.connectionState.first { it is ConnectionState.Online }
            }
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `cancelling comparePaths leaves moving and comparing clean so requests and reconnects work`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val primaryAddr = DirectAddress("192.168.1.53", 42420)
        val altAddr = DirectAddress("192.168.1.54", 42420)
        // Advertise the alternate route only in the welcome so the initial dial cannot signal the probe.
        val host = testHost(hostKey = hostKey, addresses = listOf(primaryAddr))
        val altProbeStarted = CompletableDeferred<Unit>()
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(
                attemptMs = 1_500L,
                probeMs = 5_000L,
                backoffMs = 30L,
            ),
            connect = { addr ->
                if (addr == altAddr) {
                    altProbeStarted.complete(Unit)
                    awaitCancellation()
                }
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        val welcome = welcomeJson(
                            resumeToken = "tok_cmp",
                            features = emptyList(),
                            addresses = listOf(primaryAddr, altAddr),
                        )
                        sendJson(sMem, ch, welcome)
                        while (true) {
                            val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            if (msg.value.str("type") == "request") {
                                val id = msg.value.int("id")!!
                                sendJson(sMem, ch, jsonObj("type" to "response", "id" to id, "result" to jsonObj("alive" to true)))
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
            withTimeout(15_000L) { channel.connectionState.first { it is ConnectionState.Online } }

            val compareJob = launch { channel.comparePaths() }
            withTimeout(15_000L) { altProbeStarted.await() }
            compareJob.cancel()
            compareJob.join()
            assertTrue(compareJob.isCancelled)

            // After cancellation, channel must not be stuck holding requests or deadlocking serveLoop.
            val resp = withTimeout(15_000L) { channel.request("health.check", jsonObj()) }
            assertEquals("true", (resp as? JsonObject)?.get("alive")?.toString())
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `OkHttpRelaySocket cancels unopened upgrade and RelayDial classifies IO failure as Unreachable`(): Unit = runBlocking {
        val cancelCalls = AtomicInteger(0)
        val closeCalls = AtomicInteger(0)
        val capturedListener = CompletableDeferred<Pair<WebSocket, WebSocketListener>>()
        val fakeClient = object : OkHttpClient() {
            override fun newWebSocket(request: Request, listener: WebSocketListener): WebSocket {
                val ws = object : WebSocket {
                    override fun request(): Request = request
                    override fun queueSize(): Long = 0L
                    override fun send(text: String): Boolean = true
                    override fun send(bytes: ByteString): Boolean = true
                    override fun close(code: Int, reason: String?): Boolean {
                        closeCalls.incrementAndGet()
                        return true
                    }

                    override fun cancel() {
                        cancelCalls.incrementAndGet()
                    }
                }
                capturedListener.complete(ws to listener)
                return ws
            }
        }

        // 1. Closing before onOpen must invoke ws.cancel(), not only ws.close(1000, null).
        val socket = OkHttpRelaySocket("wss://relay.kettu.sh/v1/hosts/test/connect", null, fakeClient)
        val openJob = launch(Dispatchers.IO) { runCatching { socket.open() } }
        withTimeout(15_000L) { capturedListener.await() }
        socket.close()
        openJob.join()
        assertTrue(cancelCalls.get() >= 1, "Unopened WebSocket close() must call ws.cancel()")
        assertEquals(0, closeCalls.get(), "Unopened WebSocket close() should not only queue graceful close")

        // 2. onFailure with IOException must preserve cause and classify as Unreachable (NOT Offline).
        val listener2 = CompletableDeferred<Pair<WebSocket, WebSocketListener>>()
        val client2 = object : OkHttpClient() {
            override fun newWebSocket(request: Request, listener: WebSocketListener): WebSocket {
                val ws = object : WebSocket {
                    override fun request(): Request = request
                    override fun queueSize(): Long = 0L
                    override fun send(text: String): Boolean = true
                    override fun send(bytes: ByteString): Boolean = true
                    override fun close(code: Int, reason: String?): Boolean = true
                    override fun cancel() = Unit
                }
                val resp = Response.Builder()
                    .request(request)
                    .protocol(Protocol.HTTP_1_1)
                    .code(101)
                    .message("Switching Protocols")
                    .build()
                listener.onOpen(ws, resp)
                listener2.complete(ws to listener)
                return ws
            }
        }
        val relaySocket2 = OkHttpRelaySocket("wss://relay.kettu.sh/v1/hosts/test/connect", null, client2)
        val dialDeferred = async {
            RelayDial.dial(
                relays = listOf(RelayEndpoint(Relay.MAIN)),
                id = Relay.hostId(ByteArray(32) { 7 }),
                token = { "tok" },
                timeoutMs = 2_000L,
                open = { _, _ -> relaySocket2 },
            )
        }
        val (ws2, cb2) = withTimeout(15_000L) { listener2.await() }
        cb2.onFailure(ws2, IOException("Connection reset by peer"), null)
        assertEquals(RelayDialResult.Unreachable, withTimeout(15_000L) { dialDeferred.await() })

        // 3. Pinned relay TLS failure maps to PinMismatch rather than generic Unreachable.
        val pinMismatch = RelayDial.dial(
            relays = listOf(RelayEndpoint("https://relay.example.com", pin = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")),
            id = Relay.hostId(ByteArray(32) { 8 }),
            token = { "tok" },
            timeoutMs = 2_000L,
            open = { _, _ ->
                MemoryRelaySocket(
                    mem = MemoryTransport.pair().first,
                    openError = SSLHandshakeException("Relay certificate SPKI fingerprint mismatch"),
                )
            },
        )
        assertEquals(RelayDialResult.PinMismatch, pinMismatch)
    }

    @Test
    fun `signed-in token failure reports TOKEN_REFRESH_FAILED and 4401 triggers token refresh retry`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val relayId = Relay.hostId(hostKey.publicKey)
        val host = testHost(
            hostKey = hostKey,
            relay = HostRelay(id = relayId, urls = listOf(Relay.MAIN)),
        )

        // Part A: Signed in, but token() returns null due to transient network error.
        val channelA = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            relay = RemoteChannel.RelayAccess(
                token = { null },
                isSignedIn = { true },
            ),
            timing = RemoteChannel.Timing(attemptMs = 1_000L, backoffMs = 500L),
        )
        try {
            channelA.start()
            val failed = withTimeout(15_000L) {
                channelA.connectionState.first { it is ConnectionState.Failed } as ConnectionState.Failed
            }
            assertEquals(RelayProblem.UNREACHABLE, failed.problem)
            assertEquals(ConnectionFailure.TOKEN_REFRESH_FAILED, failed.failure)
        } finally {
            channelA.stop()
        }

        // Part B: 4401 UNAUTHORIZED causes RemoteChannel to refresh token once and succeed.
        val refusedSeen = Collections.synchronizedList(mutableListOf<String?>())
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())
        val dialCount = AtomicInteger(0)
        val channelB = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            relay = RemoteChannel.RelayAccess(
                token = { refused ->
                    refusedSeen.add(refused)
                    if (refused == null) "stale_token" else "fresh_token"
                },
                isSignedIn = { true },
                open = { _, _ ->
                    if (dialCount.incrementAndGet() == 1) {
                        MemoryRelaySocket(
                            mem = MemoryTransport.pair().first,
                            closeOnReceive = RelaySocketClosedException(RelayRefusal.UNAUTHORIZED.closeCode),
                        )
                    } else {
                        val (cMem, sMem) = MemoryTransport.pair()
                        val job = launch(Dispatchers.Default) {
                            try {
                                val ch = acceptHostHandshake(sMem, hostKey)
                                ch.open(sMem.receive())
                                sendJson(sMem, ch, welcomeJson(resumeToken = "tok_refreshed"))
                                while (true) {
                                    ch.open(sMem.receive())
                                }
                            } catch (_: Throwable) {
                            }
                        }
                        serverJobs.add(job)
                        MemoryRelaySocket(cMem)
                    }
                },
            ),
            timing = RemoteChannel.Timing(attemptMs = 2_000L, backoffMs = 50L),
        )
        try {
            channelB.start()
            withTimeout(15_000L) { channelB.connectionState.first { it is ConnectionState.Online } }
            assertEquals(listOf(null, "stale_token"), refusedSeen)
        } finally {
            channelB.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `slow black-hole direct IP timeout preserves fast relay verdict instead of UNREACHABLE`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val relayId = Relay.hostId(hostKey.publicKey)
        val host = testHost(
            hostKey = hostKey,
            addresses = listOf(DirectAddress("10.255.255.1", 42420)),
            relay = HostRelay(id = relayId, urls = listOf(Relay.MAIN)),
        )

        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            relay = RemoteChannel.RelayAccess(
                token = { "relay_tok" },
                open = { _, _ ->
                    // Relay immediately tells us the computer is offline (4404).
                    MemoryRelaySocket(
                        mem = MemoryTransport.pair().first,
                        closeOnReceive = RelaySocketClosedException(RelayRefusal.OFFLINE.closeCode),
                    )
                },
            ),
            timing = RemoteChannel.Timing(
                attemptMs = 300L,
                backoffMs = 500L,
            ),
            connect = {
                // Direct IP hangs longer than attemptMs, triggering attempt timeout cancellation.
                delay(5_000L)
                throw IOException("timed out")
            },
        )
        try {
            channel.start()
            val state = withTimeout(15_000L) {
                channel.connectionState.first { it is ConnectionState.Offline || it is ConnectionState.Failed }
            }
            assertTrue(
                state is ConnectionState.Offline,
                "Expected ConnectionState.Offline from fast 4404 relay verdict, got $state",
            )
        } finally {
            channel.stop()
        }
    }

    @Test
    fun `retry on ordinary dial failure skips backoff`(): Unit = runBlocking {
        val deviceKey = NoiseKeyPair.generate()
        val nextDial = CompletableDeferred<Unit>()
        val attempts = AtomicInteger()
        val channel = RemoteChannel(
            host = testHost(NoiseKeyPair.generate(), addresses = listOf(DirectAddress("127.0.0.1", 42420))),
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(reconnectingMs = 0L, backoffMs = 60_000L, maxBackoffMs = 60_000L),
            connect = {
                if (attempts.incrementAndGet() == 1) throw IOException("Simulated dial failure")
                nextDial.complete(Unit)
                awaitCancellation()
            },
        )
        // Observe the failed state inline, before the runner starts waiting.
        val retry = launch(Dispatchers.Unconfined, start = CoroutineStart.UNDISPATCHED) {
            channel.connectionState.first {
                if (it is ConnectionState.Failed) {
                    channel.retry()
                    true
                } else {
                    false
                }
            }
        }
        try {
            channel.start()
            withTimeout(10_000L) { nextDial.await() }
            assertEquals(2, attempts.get())
        } finally {
            retry.cancel()
            channel.stop()
        }
    }

    @Test
    fun `manual retry and networkChanged interrupt stalled dial and recover after OTHER_ACCOUNT`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val directAddr = DirectAddress("192.168.1.60", 42420)
        val host = testHost(hostKey = hostKey, addresses = listOf(directAddr))

        val stalledStarted = CompletableDeferred<Unit>()
        val round = AtomicInteger(0)
        val sendOtherAccount = AtomicBoolean(false)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(
                attemptMs = 10_000L,
                backoffMs = 5_000L,
            ),
            connect = {
                val r = round.incrementAndGet()
                if (r == 1) {
                    // Simulate a stalled connection on a dead network that would otherwise hang 10s.
                    stalledStarted.complete(Unit)
                    delay(10_000L)
                    throw IOException("dead network")
                }
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        val hello = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                        assertEquals("acct_1", hello.value.str("account"))
                        if (sendOtherAccount.get()) {
                            sendJson(sMem, ch, jsonObj("type" to "closing", "reason" to "other_account"))
                            sMem.close()
                        } else {
                            sendJson(sMem, ch, welcomeJson(resumeToken = "tok_recovered_$r"))
                            while (true) {
                                ch.open(sMem.receive())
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
            withTimeout(15_000L) { stalledStarted.await() }

            // 1. networkChanged() must cancel the 10s stalled attempt and connect immediately.
            sendOtherAccount.set(true)
            val startMs = System.currentTimeMillis()
            channel.networkChanged()
            val failedOtherAccount = withTimeout(15_000L) {
                channel.connectionState.first { it is ConnectionState.Failed } as ConnectionState.Failed
            }
            assertEquals(ClosingReason.OTHER_ACCOUNT, failedOtherAccount.reason)
            assertTrue(
                System.currentTimeMillis() - startMs < 2_500L,
                "networkChanged() must interrupt the stalled 10s dial immediately",
            )

            // 2. Manual retry() must restart the loop after OTHER_ACCOUNT once fixed on the host.
            sendOtherAccount.set(false)
            channel.retry()
            withTimeout(15_000L) {
                channel.connectionState.first { it is ConnectionState.Online }
            }
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `a retry made while the loop is ending starts it again`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val dials = AtomicInteger(0)
        val channel = RemoteChannel(
            host = testHost(hostKey = hostKey, addresses = listOf(DirectAddress("192.168.1.61", 42420))),
            client = testClient,
            deviceKey = { deviceKey },
            connect = {
                val turnsAway = dials.incrementAndGet() == 1
                val (client, server) = MemoryTransport.pair()
                launch(Dispatchers.Default) {
                    runCatching {
                        val noise = acceptHostHandshake(server, hostKey)
                        noise.open(server.receive())
                        val reply = if (turnsAway) {
                            jsonObj("type" to "closing", "reason" to "other_account")
                        } else {
                            welcomeJson()
                        }
                        sendJson(server, noise, reply)
                        while (true) server.receive()
                    }
                }
                client
            },
        )
        // Unconfined, so it retries from inside the call that reports the failure, before the loop can return.
        val retrying = launch(Dispatchers.Unconfined) {
            channel.connectionState.first { it is ConnectionState.Failed }
            channel.retry()
        }
        try {
            channel.start()
            withTimeout(5_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            assertEquals(2, dials.get())
        } finally {
            retrying.cancel()
            channel.stop()
        }
    }

    @Test
    fun `a network change while a dial is starting interrupts that dial`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val dials = AtomicInteger(0)
        val redialed = CompletableDeferred<Unit>()
        lateinit var channel: RemoteChannel
        channel = RemoteChannel(
            host = testHost(hostKey = hostKey, addresses = listOf(DirectAddress("192.168.1.62", 42420))),
            client = testClient,
            deviceKey = { deviceKey },
            // The first dial connects before the loop has recorded the attempt it belongs to.
            dispatcher = InlineDispatcher,
            connect = {
                if (dials.incrementAndGet() == 1) channel.networkChanged() else redialed.complete(Unit)
                awaitCancellation()
            },
        )
        try {
            channel.start()
            // Uninterrupted, the first dial would hang for the 10 seconds an attempt may take.
            withTimeout(5_000L) { redialed.await() }
        } finally {
            channel.stop()
        }
    }

    @Test
    fun `executeCancellable aborts hung HTTP request immediately on coroutine cancellation`(): Unit = runBlocking {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            val accepted = CompletableDeferred<Unit>()
            val acceptJob = launch(Dispatchers.IO) {
                runCatching {
                    val sock = server.accept()
                    accepted.complete(Unit)
                    // Hold the socket open without sending any HTTP response bytes.
                    delay(15_000L)
                    sock.close()
                }
            }
            val client = OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(15, TimeUnit.SECONDS)
                .build()
            val request = Request.Builder().url("http://127.0.0.1:${server.localPort}/v1").get().build()

            val callJob = launch(Dispatchers.Default) {
                try {
                    client.executeCancellable(request) { it.code }
                } catch (_: CancellationException) {
                }
            }
            withTimeout(15_000L) { accepted.await() }
            val startMs = System.currentTimeMillis()
            callJob.cancel()
            withTimeout(15_000L) { callJob.join() }
            assertTrue(
                System.currentTimeMillis() - startMs < 1_000L,
                "executeCancellable must cancel the OkHttp call promptly instead of waiting 15s",
            )
            acceptJob.cancel()
        }
    }

    @Test
    fun `RelayRegionService tracks recently refused relay tokens without polluting account accessToken`(): Unit = runBlocking {
        val accessTokenRefusedArgs = Collections.synchronizedList(mutableListOf<String?>())
        val exchangeCount = AtomicInteger(0)
        val service = RelayRegionService(
            accessToken = { refused ->
                accessTokenRefusedArgs.add(refused)
                "oauth_access_token"
            },
            exchangeRelayToken = {
                val n = exchangeCount.incrementAndGet()
                if (n == 1) {
                    RelayToken(token = "relay_jwt_1", expiresAtMs = System.currentTimeMillis() + 3_600_000L)
                } else {
                    throw IOException("temporary relay token exchange failure")
                }
            },
            fetcher = com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher { req ->
                if (req.url.endsWith(Relay.INFO_PATH)) {
                    com.anzhiyu.yuyucode.kit.account.AccountHttpResponse(
                        statusCode = 200,
                        body = """{"relay":"kettu","features":["relay-tokens"]}""".toByteArray(),
                    )
                } else {
                    com.anzhiyu.yuyucode.kit.account.AccountHttpResponse(statusCode = 404, body = ByteArray(0))
                }
            },
        )
        try {
            service.setActive(true)
            val first = service.token(null)
            assertEquals("relay_jwt_1", first)

            // First rejection clears relay_jwt_1 and falls back to accessToken(null).
            val fallback1 = service.token(refused = "relay_jwt_1")
            assertEquals("oauth_access_token", fallback1)

            // A second concurrent rejection of the same already-cleared relay_jwt_1 must ALSO
            // recognize it as a relay token and pass refused = null to accessToken().
            val fallback2 = service.token(refused = "relay_jwt_1")
            assertEquals("oauth_access_token", fallback2)
            assertEquals(listOf(null, null), accessTokenRefusedArgs)
        } finally {
            service.close()
        }
    }

    @Test
    fun `protocol 4 welcome without account clears stale host accountId`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val signedInHost = testHost(
            hostKey = hostKey,
            addresses = listOf(DirectAddress("127.0.0.1", 42420)),
        ).copy(accountId = "acct_stale")

        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())
        val channel = RemoteChannel(
            host = signedInHost,
            client = testClient,
            deviceKey = { deviceKey },
            connect = {
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson(account = null, resumeToken = null))
                        delay(5_000L)
                    } catch (_: Throwable) {
                    } finally {
                        sMem.close()
                    }
                }
                serverJobs += job
                cMem
            },
        )
        try {
            channel.start()
            withTimeout(15_000L) {
                channel.connectionState.first { it is ConnectionState.Online }
            }
            assertNull(
                channel.host.accountId,
                "Protocol 4 welcome omitting account must clear a previously stored accountId",
            )
            assertNull(channel.hostState.value.accountId)
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `background keepalive keeps heartbeat active, reconnects on transient drop, and avoids foreground teardown`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val directAddr = DirectAddress("192.168.1.58", 42420)
        val host = testHost(hostKey = hostKey, addresses = listOf(directAddr))
        val connectionCount = AtomicInteger(0)
        val resumedCount = AtomicInteger(0)
        val backgroundPingsOnFirst = AtomicInteger(0)
        val backgroundPingsOnSecond = AtomicInteger(0)
        val firstBgPingSeen = CompletableDeferred<Unit>()
        val secondBgPingSeen = CompletableDeferred<Unit>()
        val firstServerTransport = java.util.concurrent.atomic.AtomicReference<MemoryTransport?>(null)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())
        val statesSeen = Collections.synchronizedList(mutableListOf<ConnectionState>())

        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(
                attemptMs = 1_500L,
                backoffMs = 20L,
                maxBackoffMs = 60L,
                quietMs = 80L,
                answerMs = 2_000L,
                waitingQuietMs = 60L,
                waitingAnswerMs = 1_000L,
                hostSilenceMs = 500L,
            ),
            connect = {
                val idx = connectionCount.incrementAndGet()
                val (cMem, sMem) = MemoryTransport.pair()
                if (idx == 1) firstServerTransport.set(sMem)
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        val hello = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                        val isResume = hello.value.obj("resume") != null
                        if (isResume) resumedCount.incrementAndGet()
                        sendJson(
                            sMem,
                            ch,
                            welcomeJson(
                                resumeToken = "tok_bg_$idx",
                                resumedRequest = if (isResume) 0 else null,
                            ),
                        )
                        while (true) {
                            val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            when (msg.value.str("type")) {
                                "ping" -> {
                                    sendJson(sMem, ch, pongMessage())
                                    // The first ping of each connection only checks the handshake.
                                    if (idx == 1 && backgroundPingsOnFirst.incrementAndGet() >= 2) {
                                        firstBgPingSeen.complete(Unit)
                                    } else if (idx == 2 && backgroundPingsOnSecond.incrementAndGet() >= 2) {
                                        secondBgPingSeen.complete(Unit)
                                    }
                                }
                                "request" -> {
                                    val wireId = msg.value.int("id")!!
                                    sendJson(
                                        sMem,
                                        ch,
                                        jsonObj(
                                            "type" to "response",
                                            "id" to wireId,
                                            "result" to jsonObj("conn" to idx),
                                        ),
                                    )
                                }
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )
        val subscribed = CompletableDeferred<Unit>()
        val stateCollector = launch(Dispatchers.Default) {
            channel.messages
                .onStart { subscribed.complete(Unit) }
                .collect { msg ->
                    if (msg is ChannelMessage.State) statesSeen.add(msg.state)
                }
        }

        try {
            withTimeout(5_000L) { subscribed.await() }
            channel.start()
            withTimeout(10_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            assertEquals(1, connectionCount.get())

            // Enable background keepalive before entering background.
            channel.setBackgroundKeepAlive(true)
            channel.setForeground(false)

            // 1. Background heartbeat keeps firing while backgrounded.
            withTimeout(5_000L) { firstBgPingSeen.await() }
            assertEquals(1, connectionCount.get())

            // 2. Simulate a transient drop in background -> channel reconnects and resumes in the
            // background without waiting for setForeground(true).
            statesSeen.clear()
            firstServerTransport.get()?.close()

            withTimeout(10_000L) {
                while (connectionCount.get() < 2) delay(15L)
                secondBgPingSeen.await()
            }
            assertEquals(1, resumedCount.get())
            assertEquals(ConnectionState.Online, channel.connectionState.value)
            assertFalse(
                statesSeen.any { it is ConnectionState.Reconnecting || it is ConnectionState.Failed || it is ConnectionState.Offline },
                "Quiet background resume must not surface Reconnecting/Failed states: $statesSeen",
            )

            // 3. Returning to foreground reuses the already-live socket without reconnecting.
            channel.setForeground(true)
            val reply = withTimeout(5_000L) { channel.request("ping.check", jsonObj()) }
            assertEquals(2, reply.int("conn"))
            assertEquals(2, connectionCount.get())
            assertEquals(ConnectionState.Online, channel.connectionState.value)
        } finally {
            stateCollector.cancel()
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `background without keepalive parks after drop until keepalive or foreground wakes it`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val directAddr = DirectAddress("192.168.1.59", 42420)
        val host = testHost(hostKey = hostKey, addresses = listOf(directAddr))
        val connectionCount = AtomicInteger(0)
        val allowConnect = AtomicBoolean(true)
        val firstServerTransport = java.util.concurrent.atomic.AtomicReference<MemoryTransport?>(null)
        val secondServerTransport = java.util.concurrent.atomic.AtomicReference<MemoryTransport?>(null)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(
                attemptMs = 1_500L,
                backoffMs = 30L,
                maxBackoffMs = 60L,
                quietMs = 10_000L,
                answerMs = 2_000L,
            ),
            connect = {
                val idx = connectionCount.incrementAndGet()
                if (!allowConnect.get()) throw IOException("offline")
                val (cMem, sMem) = MemoryTransport.pair()
                if (idx == 1) firstServerTransport.set(sMem)
                if (idx == 2) secondServerTransport.set(sMem)
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        val hello = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                        val resumed = if (hello.value.obj("resume") != null) 0 else null
                        sendJson(sMem, ch, welcomeJson(resumeToken = "tok_park_$idx", resumedRequest = resumed))
                        while (true) {
                            val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            when (msg.value.str("type")) {
                                "ping" -> sendJson(sMem, ch, pongMessage())
                                "request" -> {
                                    val wireId = msg.value.int("id")!!
                                    sendJson(
                                        sMem,
                                        ch,
                                        jsonObj(
                                            "type" to "response",
                                            "id" to wireId,
                                            "result" to jsonObj("conn" to idx),
                                        ),
                                    )
                                }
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
            withTimeout(10_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            assertEquals(1, withTimeout(5_000L) { channel.request("probe", jsonObj()).int("conn") })
            assertEquals(1, connectionCount.get())

            // Background WITHOUT keepalive: dropping the socket must park runLoop cleanly.
            channel.setBackgroundKeepAlive(false)
            channel.setForeground(false)
            firstServerTransport.get()?.close()
            delay(250L)
            assertEquals(1, connectionCount.get(), "Channel must stay parked in background when keepalive is disabled")

            // Enabling background keepalive while already parked immediately wakes and reconnects.
            channel.setBackgroundKeepAlive(true)
            withTimeout(10_000L) {
                while (connectionCount.get() < 2) delay(15L)
                assertEquals(2, channel.request("probe", jsonObj()).int("conn"))
                channel.connectionState.first { it is ConnectionState.Online }
            }

            // Disabling keepalive while offline/retrying in background stops further dials.
            allowConnect.set(false)
            secondServerTransport.get()?.close()
            withTimeout(5_000L) {
                while (connectionCount.get() < 3) delay(15L)
            }
            channel.setBackgroundKeepAlive(false)
            delay(150L)
            val parkedCount = connectionCount.get()
            delay(250L)
            assertEquals(parkedCount, connectionCount.get(), "Disabling background keepalive must stop background retries")

            // Returning to foreground resumes dialing and reconnects.
            allowConnect.set(true)
            channel.setForeground(true)
            withTimeout(10_000L) {
                channel.connectionState.first { it is ConnectionState.Online }
            }
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `foreground resume past hostSilenceMs preserves healthy socket when prior ping timestamp elapsed during sleep`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val directAddr = DirectAddress("192.168.1.60", 42420)
        val host = testHost(hostKey = hostKey, addresses = listOf(directAddr))
        val monoClock = AtomicLong(1_000L)
        val connectionCount = AtomicInteger(0)
        val pingCount = AtomicInteger(0)
        val firstPingSeen = CompletableDeferred<Unit>()
        val secondPingAnswered = CompletableDeferred<Unit>()
        val answerPings = AtomicBoolean(false)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(
                attemptMs = 1_500L,
                backoffMs = 30L,
                maxBackoffMs = 60L,
                hostSilenceMs = 20_000L,
                waitingQuietMs = 2_000L,
                quietMs = 80L,
                answerMs = 5_000L,
                waitingAnswerMs = 1_000L,
            ),
            nowMonotonicMs = { monoClock.get() },
            connect = {
                val idx = connectionCount.incrementAndGet()
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson(resumeToken = "tok_stale_ping_$idx"))
                        while (true) {
                            val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            when (msg.value.str("type")) {
                                "ping" -> {
                                    // Not counting the one that only checks the handshake.
                                    val n = pingCount.getAndIncrement()
                                    if (n == 1) {
                                        firstPingSeen.complete(Unit)
                                    }
                                    if (answerPings.get()) {
                                        sendJson(sMem, ch, pongMessage())
                                        if (n >= 2) secondPingAnswered.complete(Unit)
                                    }
                                }
                                "request" -> {
                                    val wireId = msg.value.int("id")!!
                                    sendJson(
                                        sMem,
                                        ch,
                                        jsonObj(
                                            "type" to "response",
                                            "id" to wireId,
                                            "result" to jsonObj("conn" to idx),
                                        ),
                                    )
                                }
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
            withTimeout(10_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            assertEquals(1, withTimeout(5_000L) { channel.request("probe", jsonObj()).int("conn") })
            channel.setForeground(false)

            // Wait for keepAliveJob to send ping #1 without answering yet (simulating suspend right after ping).
            monoClock.addAndGet(100L)
            withTimeout(5_000L) { firstPingSeen.await() }

            // Simulate 25s Doze advance (> hostSilenceMs and >> waitingAnswerMs), then peer responds on wake.
            answerPings.set(true)
            monoClock.addAndGet(25_000L)
            channel.setForeground(true)

            withTimeout(5_000L) { secondPingAnswered.await() }
            assertEquals(1, withTimeout(5_000L) { channel.request("probe", jsonObj()).int("conn") })
            assertEquals(1, connectionCount.get(), "Fresh foreground probe must preserve healthy live socket")
            assertEquals(ConnectionState.Online, channel.connectionState.value)
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }
}

/** Runs a coroutine where it is started or resumed, so it gets as far as it can before its starter goes on. */
internal object InlineDispatcher : CoroutineDispatcher() {
    override fun dispatch(context: CoroutineContext, block: Runnable) = block.run()
}
