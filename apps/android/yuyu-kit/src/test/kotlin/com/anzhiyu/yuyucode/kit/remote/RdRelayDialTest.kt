package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strList
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts.Relay as RelayResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.concurrent.atomic.AtomicReference

@OptIn(ExperimentalCoroutinesApi::class)
class RdRelayDialTest {
    private val vector = Json.parseToJsonElement(
        checkNotNull(javaClass.getResource("/rd-relay-vectors.json")).readText(),
    )
    private val epoch = checkNotNull(vector.long("now"))
    private val pin = "pMmcgKlr9aaNa4A3uFrf26QGcqSZFVdc5Q0kFhCJeSs"
    private val origin = "https://192.0.2.4:35443"
    private val hostId = "a".repeat(26)
    private val account = checkNotNull(vector.str("a"))
    private val family = checkNotNull(vector.str("f"))
    private val id = checkNotNull(vector.str("regionId"))
    private val login = Any()
    private val binding = RdRelayBinding(id, 7, "viewer-1")

    private fun grant(
        token: String = checkNotNull(vector.str("token")),
        expires: Long = epoch + 3_600_000,
        node: String = id,
        generation: Long = 7,
        alias: String = account,
        device: String = family,
        endpoint: String = origin,
        authorization: Any = login,
    ) = RdRelayGrant(
        node, endpoint, pin, "Sample", emptyMap(), generation, 3, token, expires, alias, device, authorization,
    )

    private fun refresh(authorization: Any = login, device: String = family): RdRelayGrant {
        val expires = epoch + 6_000_000L
        val claims = jsonObj(
            "k" to "k1", "n" to id, "a" to account, "f" to device,
            "i" to epoch + 2_400_000L, "e" to expires, "rd" to 7,
        )
        val payload = Base64Url.encode(claims.toString().toByteArray())
        return grant("kr2.$payload." + Base64Url.encode(ByteArray(64)), expires, device = device, authorization = authorization)
    }

    private class Socket(
        private val refusal: Int? = null,
        private val wire: MemoryTransport? = null,
        private val opening: suspend () -> Unit = {},
    ) : RelaySocket {
        val messages = mutableListOf<JsonObject>()
        var closed = false
        var joined = false
        override suspend fun open() = opening()
        override fun send(message: RelaySocketMessage) {
            when (message) {
                is RelaySocketMessage.Text -> messages.add(Json.parseToJsonElement(message.text).jsonObject)
                is RelaySocketMessage.Data -> checkNotNull(wire).send(message.data)
            }
        }

        override suspend fun receive(): RelaySocketMessage {
            if (!joined) {
                if (refusal != null) throw RelaySocketClosedException(refusal)
                joined = true
                return RelaySocketMessage.Text("""{"type":"joined"}""")
            }
            return try {
                RelaySocketMessage.Data(checkNotNull(wire).receive())
            } catch (_: TransportException) {
                throw RelaySocketClosedException(4430)
            }
        }

        override suspend fun drained(below: Int) = Unit
        override fun close() {
            closed = true
            wire?.close()
        }
    }

    private fun dial(
        socket: Socket,
        probe: suspend (String, String) -> Boolean = { _, _ -> true },
        open: (String, String) -> RelaySocket = { _, _ -> socket },
        current: (RdRelayGrant) -> Boolean = { true },
        renew: suspend (RdRelayGrant, Boolean) -> RdRelayGrant? = { _, _ -> error("Unexpected refresh") },
        now: () -> Long = { epoch },
    ) = RdRelayDial(probe, open, current, renew, now)

    @Test
    fun `dedicated probe and upgrade use the signed endpoint and only the node token`() = runTest {
        val socket = Socket()
        val visited = mutableListOf<Pair<String, String>>()
        val dial = dial(
            socket,
            probe = { url, actualPin -> visited.add(url to actualPin) },
            open = { url, actualPin -> visited.add(url to actualPin); socket },
        )
        val initial = grant()
        val (joined, accepted) = dial.connect(hostId, initial, 5000)
        assertSame(socket, joined)
        assertSame(initial, accepted)
        assertEquals(
            listOf("$origin/v1" to pin, "wss://192.0.2.4:35443/v1/rd/hosts/$hostId/connect" to pin),
            visited,
        )
        assertEquals(listOf(jsonObj("type" to "connect", "token" to initial.token)), socket.messages)
        for (client in listOf(Discovery.buildHttpClient(pin), rdSocketClient)) {
            assertFalse(client.followRedirects)
            assertFalse(client.followSslRedirects)
        }
    }

    @Test
    fun `wrong credentials capability policy and cancelled opens send nothing`() = runTest {
        val socket = Socket()
        var probes = 0
        val dial = dial(socket, probe = { _, _ -> probes++; true })
        for (invalid in listOf(
            grant(grant().token.replaceFirst("kr2.", "kr1.")), grant("account-access-token"),
            grant(checkNotNull(vector.str("ordinary"))), grant(node = "other"), grant(generation = 8),
            grant(device = "0".repeat(32)), grant(alias = "1".repeat(32)),
            grant(endpoint = "https://elsewhere.invalid:35443"), grant(expires = epoch),
        )) {
            assertTrue(runCatching { dial.connect(hostId, invalid, 5000) }.isFailure)
        }
        assertEquals(0, probes)
        assertTrue(runCatching { dial.connect("../host", grant(), 5000) }.isFailure)
        val old = dial(socket, probe = { _, _ -> false })
        assertTrue(runCatching { old.connect(hostId, grant(), 5000) }.isFailure)
        var current = true
        val revoked = Socket { current = false }
        assertTrue(runCatching { dial(revoked, current = { current }).connect(hostId, grant(), 5000) }.isFailure)
        assertTrue(revoked.closed)
        val started = CompletableDeferred<Unit>()
        val pending = Socket {
            started.complete(Unit)
            awaitCancellation()
        }
        val job = launch { dial(pending).connect(hostId, grant(), 5000) }
        started.await()
        job.cancelAndJoin()
        assertTrue(pending.closed)
        assertTrue(listOf(socket, revoked, pending).all { it.messages.isEmpty() })
    }

    @Test
    fun `capacity is terminal and only credential refusals retry once on the same route`() = runTest {
        val initial = grant()
        for ((code, result) in listOf(
            4430 to RelayResult.BUSY, 4431 to RelayResult.ACCOUNT_LIMIT,
            4429 to RelayResult.NODE_FAILED, 4404 to RelayResult.NODE_FAILED,
            4401 to RelayResult.FORBIDDEN, 4403 to RelayResult.FORBIDDEN,
        )) {
            val sockets = mutableListOf<Socket>()
            var renewals = 0
            val dial = dial(
                Socket(),
                open = { _, _ -> Socket(code).also { sockets.add(it) } },
                renew = { _, rejected -> assertTrue(rejected); renewals++; refresh() },
                now = { epoch + 2_400_000 },
            )
            val error = runCatching { dial.connect(hostId, initial, 5000) }.exceptionOrNull()
            assertEquals(result, rdRelayFailure(checkNotNull(error)))
            val retries = if (result == RelayResult.FORBIDDEN) 1 else 0
            assertEquals(retries, renewals)
            assertEquals(1 + retries, sockets.size)
            assertTrue(sockets.all { it.closed })
            assertEquals(initial.token, sockets.first().messages.single().str("token"))
            if (retries != 0) assertEquals(refresh().token, sockets.last().messages.single().str("token"))
        }
        for (wrong in listOf(refresh(Any()), refresh(device = "2".repeat(32)), grant("kr1.invalid"))) {
            val refused = Socket(4403)
            val dial = dial(refused, renew = { _, _ -> wrong }, now = { epoch + 2_400_000 })
            assertTrue(runCatching { dial.connect(hostId, initial, 5000) }.isFailure)
            assertEquals(1, refused.messages.size)
        }
    }

    @Test
    fun `unavailable renewal waits only for the current deadline`() = runTest {
        for (revoked in listOf(false, true)) {
            val start = testScheduler.currentTime
            val now = { epoch + testScheduler.currentTime - start }
            val socket = Socket()
            val original = grant()
            var valid = true
            val dial = dial(
                socket, current = { valid }, now = now,
                renew = { _, _ -> valid = !revoked; null },
            )
            dial.maintain(socket, AtomicReference(original))
            assertEquals(original.expiresAtMs - (if (revoked) 60_000L else 0L), now())
            assertTrue(socket.messages.isEmpty())
        }
    }

    @Test
    fun `renewal preserves the login and node and never extends an expired grant`() = runTest {
        val next = refresh()
        val socket = Socket()
        val current = AtomicReference(grant())
        val dial = dial(
            socket,
            renew = { previous, rejected ->
                assertFalse(rejected)
                if (previous === next) null else next
            },
            now = { epoch + testScheduler.currentTime },
        )
        dial.maintain(socket, current)
        assertSame(next, current.get())
        assertEquals(listOf(jsonObj("type" to "token", "token" to next.token)), socket.messages)

        for (wrong in listOf(refresh(Any()), refresh(device = "2".repeat(32)), grant("kr1.invalid"), next)) {
            val rejected = Socket()
            val start = testScheduler.currentTime
            val slow = dial(
                rejected,
                renew = { _, _ ->
                    if (wrong === next) delay(60_001)
                    wrong
                },
                now = { epoch + testScheduler.currentTime - start },
            )
            slow.maintain(rejected, AtomicReference(grant()))
            assertTrue(rejected.messages.isEmpty())
        }
    }

    @Test
    fun `dedicated stream pair cannot be pooled duplicated or reassigned`() {
        val transport = RdRelayTransport(Socket(), binding, "Sample") {}
        val control = LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, "rd/control")
        val video = control.copy(channel = "rd/video")
        val meta = jsonObj("viewerId" to binding.viewerId)
        fun rejects(target: LaneTarget, metadata: JsonObject? = meta) {
            val denied = runCatching { transport.reserveStream(target, metadata) }.exceptionOrNull()
            assertEquals("forbidden", (denied as? HostRpcException)?.code)
        }
        for (policy in DataLaneRelayPolicy.entries) assertFalse(DataLaneRouteKind.RD_RELAY.satisfies(policy))
        val clip = control.copy(channel = "rd/clip")
        val audio = control.copy(channel = "rd/audio")
        val sound = jsonObj("viewerId" to binding.viewerId, "v" to 1)
        rejects(clip, sound)
        rejects(audio, sound)
        rejects(video)
        rejects(control, null)
        rejects(control.copy(pluginId = "example"))
        rejects(LaneTarget.Core(CoreLaneService.FILE_TRANSFER))
        transport.reserveStream(control, meta)
        assertFalse(transport.pairEnded(1))
        rejects(control)
        rejects(video, jsonObj("viewerId" to "another"))
        rejects(clip, sound)
        rejects(audio, sound)
        transport.reserveStream(video, meta)
        rejects(clip)
        rejects(clip, jsonObj("viewerId" to "another", "v" to 1))
        rejects(clip, jsonObj("viewerId" to binding.viewerId, "v" to 2))
        rejects(clip.copy(pluginId = "example"), sound)
        transport.reserveStream(clip, sound)
        rejects(audio)
        rejects(audio, jsonObj("viewerId" to "another", "v" to 1))
        rejects(audio, jsonObj("viewerId" to binding.viewerId, "v" to 2))
        rejects(audio.copy(pluginId = "example"), sound)
        repeat(2) { transport.reserveStream(audio, sound) }
        val window = RdRelayTransport(Socket(), binding.copy(purpose = COMPUTER_LIVE_FEATURE), "Sample") {}
        assertTrue(runCatching { window.reserveStream(clip, sound) }.isFailure)
        assertTrue(runCatching { window.reserveStream(audio, sound) }.isFailure)
        assertFalse(transport.pairEnded(3))
        assertFalse(transport.pairEnded(2))
        assertTrue(transport.pairEnded(1))
        rejects(video)
    }

    @Test
    fun `approval timeout reason code maps distinctly and older host reasons fall back`() {
        assertEquals(120_000L, RD_APPROVAL_TIMEOUT_MS)
        assertEquals(RelayResult.APPROVAL_TIMEOUT, rdPreparedRefusal("approval-timeout"))
        assertEquals(RelayResult.NODE_FAILED, rdPreparedRefusal("failed"))
        assertEquals(RelayResult.NODE_FAILED, rdPreparedRefusal("unknown-older-reason"))

        val timeoutPrep = RdPreparation(binding) {}
        timeoutPrep.receive(
            jsonObj(
                "type" to "rd.prepared",
                "regionId" to binding.regionId,
                "generation" to binding.generation,
                "viewerId" to binding.viewerId,
                "reason" to "approval-timeout",
            ),
        )
        assertTrue(timeoutPrep.reply.isCompleted)
        assertEquals("approval-timeout", timeoutPrep.reply.getCompleted().reason)

        val fallbackPrep = RdPreparation(binding) {}
        fallbackPrep.receive(
            jsonObj(
                "type" to "rd.prepared",
                "regionId" to binding.regionId,
                "generation" to binding.generation,
                "viewerId" to binding.viewerId,
                "reason" to "unknown-reason",
            ),
        )
        assertFalse(fallbackPrep.reply.isCompleted)
        fallbackPrep.receive(
            jsonObj(
                "type" to "rd.prepared",
                "regionId" to binding.regionId,
                "generation" to binding.generation,
                "viewerId" to binding.viewerId,
                "reason" to "failed",
            ),
        )
        assertTrue(fallbackPrep.reply.isCompleted)
        assertEquals("failed", fallbackPrep.reply.getCompleted().reason)

        val attempts = DataLaneAttempts(
            direct = DataLaneAttempts.Direct.UNREACHABLE,
            p2p = DataLaneAttempts.P2p.NEGOTIATION_FAILED,
            relay = RelayResult.APPROVAL_TIMEOUT,
            nodeName = "Sample",
        )
        assertEquals(
            "relay_approval_timeout",
            ClientDataLane.officialRelayRestrictedError(attempts = attempts).computerLiveReason,
        )
        assertEquals(
            "host_offline",
            ClientDataLane.officialRelayRestrictedError(attempts = attempts.copy(relay = RelayResult.NODE_FAILED)).computerLiveReason,
        )
    }

    @Test
    fun `joined socket authenticates the paired Noise viewer and preserves a later capacity close`() = runBlocking {
        withTimeout(10_000L) {
            for ((features, user) in listOf(
                listOf(DATA_LANE_FEATURE) to "viewer",
                listOf(DATA_LANE_FEATURE, RD_RELAY_FEATURE) to "other",
                listOf(DATA_LANE_FEATURE, RD_RELAY_FEATURE) to "viewer",
            )) {
                val (client, host) = MemoryTransport.pair()
                val socket = Socket(wire = client)
                val hostKey = NoiseKeyPair.generate()
                val deviceKey = NoiseKeyPair.generate()
                val expected = RD_RELAY_FEATURE in features && user == "viewer"
                val channels = listOf("rd/control", "rd/video").map {
                    LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, it)
                }
                val sample = byteArrayOf(1, 2, 3)
                val peer = async {
                    val handshake = NoiseHandshake(
                        pattern = NoisePattern.IK,
                        role = NoiseHandshake.Role.Responder { it.contentEquals(deviceKey.publicKey) },
                        staticKey = hostKey,
                    )
                    handshake.readMessage(host.receive())
                    host.send(handshake.writeMessage())
                    val noise = NoiseChannel(handshake.split())
                    val hello = (noise.open(host.receive()) as NoiseChannel.Message.Json).value
                    assertEquals("data", hello.str("role"))
                    assertEquals(binding.message(), hello.obj("rd"))
                    assertTrue(RD_RELAY_FEATURE in hello.strList("features"))
                    val welcome = jsonObj(
                        "type" to "welcome", "protocol" to PROTOCOL_VERSION,
                        "host" to jsonObj("name" to "Example", "platform" to "linux", "version" to "1"),
                        "features" to features, "account" to user,
                    )
                    for (frame in noise.seal(NoiseChannel.Message.Json(welcome))) host.send(frame)
                    if (expected) for (target in channels) {
                        val message = (noise.open(host.receive()) as NoiseChannel.Message.Json).value
                        val opened = DataLaneControlMessage.fromJson(message) as DataLaneControlMessage.Open
                        assertEquals(target, opened.target)
                        assertEquals(binding.viewerId, opened.meta.str("viewerId"))
                        val ack = DataLaneControlMessage.AckOk(opened.stream, opened.initWindow)
                        for (frame in noise.seal(NoiseChannel.Message.Json(ack.toJson()))) host.send(frame)
                        if (target.channel == "rd/video") {
                            for (frame in noise.seal(NoiseChannel.Message.Bytes(opened.stream, sample))) host.send(frame)
                        }
                    }
                }
                val dropped = CompletableDeferred<RelayResult>()
                val joined = dial(socket).connect(hostId, grant(), 5000).first
                val lane = runCatching {
                    ClientDataLane.handshake(
                        transport = RdRelayTransport(joined, binding, "Sample") { dropped.complete(it) },
                        hostKey = hostKey.publicKey,
                        deviceKey = deviceKey,
                        client = ClientInfo(version = "1", account = "viewer"),
                        routeKind = DataLaneRouteKind.RD_RELAY,
                    )
                }
                if (!expected) {
                    assertTrue(lane.isFailure)
                    assertTrue(socket.closed)
                } else {
                    val connected = lane.getOrThrow()
                    assertEquals("Sample", connected.rdNodeName)
                    val streams = channels.map {
                        connected.openStream(it, meta = jsonObj("viewerId" to binding.viewerId))
                    }
                    assertEquals(2, connected.activeStreams)
                    assertArrayEquals(sample, (streams.last().events.receive() as MuxStreamEvent.Data).data)
                    host.close()
                    assertEquals(RelayResult.BUSY, dropped.await())
                    connected.close()
                }
                peer.await()
            }
        }
    }
}
