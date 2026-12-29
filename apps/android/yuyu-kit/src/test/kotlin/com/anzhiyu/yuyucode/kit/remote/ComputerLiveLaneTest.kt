package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strList
import com.anzhiyu.yuyucode.kit.instance.EgressCategory
import com.anzhiyu.yuyucode.kit.instance.EgressDecision
import com.anzhiyu.yuyucode.kit.instance.InstanceEgressGuard
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.instance.InstancePolicyEvaluator
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.windowNodeApproval
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class ComputerLiveLaneTest {
    private val viewerId = UUID.randomUUID().toString()
    private val binding = RdRelayBinding("example", 7, viewerId, "computer-live-v1")
    private val target = LaneTarget.Core(CoreLaneService.COMPUTER_LIVE)
    private val meta = jsonObj("v" to 1, "viewerId" to viewerId)
    private val fixture = RemoteChannelReconnectTest()

    @Test
    fun `dedicated preparation and cancellation cannot change the viewer purpose`() {
        val desktop = binding.copy(purpose = null)
        for (type in listOf("rd.prepare", "rd.prepared", "rd.cancel")) {
            assertEquals("computer-live-v1", binding.message(type).str("purpose"))
            assertFalse(desktop.message(type).containsKey("purpose"))
        }
        assertThrows(IllegalArgumentException::class.java) { binding.copy(purpose = "other") }
        for ((request, mismatch) in listOf(binding to desktop, desktop to binding)) {
            val pending = RdPreparation(request) {}
            pending.receive(mismatch.message("rd.prepared"))
            assertFalse(pending.reply.isCompleted)
            pending.receive(request.message("rd.prepared"))
            assertTrue(pending.reply.isCompleted)
        }
    }

    @Test
    fun `a dedicated window permits one exact stream and no desktop plugin`() {
        val (socket, peer) = MemoryTransport.pair()
        val transport = RdRelayTransport(RemoteChannelReconnectTest.MemoryRelaySocket(socket), binding, "Demo") {}
        val desktop = RdRelayTransport(
            RemoteChannelReconnectTest.MemoryRelaySocket(peer), binding.copy(purpose = null), "Demo",
        ) {}
        try {
            fun rejects(target: LaneTarget, metadata: JsonObject) {
                assertThrows(HostRpcException::class.java) { transport.reserveStream(target, metadata) }
            }
            rejects(LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, "rd/control"), meta)
            rejects(LaneTarget.Core(CoreLaneService.FILE_TRANSFER), meta)
            rejects(target, jsonObj("v" to 1, "viewerId" to "other"))
            rejects(target, jsonObj("v" to "1", "viewerId" to viewerId))
            rejects(target, jsonObj("v" to 1, "viewerId" to viewerId, "pid" to 1))
            assertThrows(HostRpcException::class.java) { desktop.reserveStream(target, meta) }
            transport.reserveStream(target, meta)
            rejects(target, meta)
            assertFalse(transport.pairEnded(1))
            assertTrue(transport.pairEnded(0))
        } finally {
            transport.close()
            desktop.close()
        }
    }

    @Test
    fun `ordinary cloud and unbound dedicated lanes refuse windows before sending any bytes`() = runBlocking {
        val host = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        for (route in DataLaneRouteKind.entries.filter { it.isOfficialRelay }) {
            val (socket, peer) = MemoryTransport.pair()
            val failure = runCatching {
                ClientDataLane.handshake(
                    transport = socket, hostKey = host.publicKey, deviceKey = device, client = fixture.testClient,
                    routeKind = route, computerLiveViewer = viewerId, welcomeTimeoutMs = 100,
                )
            }.exceptionOrNull()
            assertEquals("relay_restricted", (failure as? HostRpcException)?.computerLiveReason)
            assertTrue(socket.isClosed)
            assertTrue(runCatching { peer.receive() }.isFailure)
        }
    }

    @Test
    fun `lane refusal preserves safe host reasons without exposing error text`() {
        for (reason in listOf("screen_recording", "approval_pending", "minimized", "permission_unknown")) {
            val error = HostRpcException("forbidden", "private", reason = reason)
            val ack = DataLaneControlMessage.AckReject(1u, error)
            val parsed = DataLaneControlMessage.fromJson(ack.toJson()) as DataLaneControlMessage.AckReject
            assertEquals(reason, parsed.error?.computerLiveReason)
        }
        assertEquals("forbidden", HostRpcException("forbidden", "private", reason = "secret").computerLiveReason)
    }

    @Test
    fun `a window uses a fresh direct self hosted or dedicated lane and honors route denials`() = runBlocking {
        val situations = listOf(
            "direct", "own", "dedicated", "decline", "approval-timeout", "host-approval-timeout",
            "old-host-failed", "old-control", "old-data", "cloud",
            "policy", "signed-out", "no_rd_node", "background",
        )
        for (mode in situations) {
            exercise(mode)
        }
    }

    @Test
    fun `an independent window closes on withdrawal while the LAN control connection stays online`() =
        runBlocking { exercise("own", Refresh.REMOVE) }

    @Test
    fun `a relay withdrawn during handshake cannot open a window stream`() =
        runBlocking { exercise("own", Refresh.WELCOME) }

    @Test
    fun `a relay withdrawn while awaiting the stream acknowledgement cannot deliver a window`() =
        runBlocking { exercise("own", Refresh.ACK) }

    @Test
    fun `a LAN window survives removal of all company relays`() =
        runBlocking { exercise("direct", Refresh.REMOVE) }

    @Test
    fun `a window using a different permitted relay remains open`() =
        runBlocking { exercise("own", Refresh.OTHER) }

    @Test
    fun `a personal window needs no company relay list`() =
        runBlocking { exercise("own", Refresh.PERSONAL) }

    @Test
    fun `a signed out local pairing can still view a window without a company list`() =
        runBlocking { exercise("own", Refresh.SIGNED_OUT) }

    @Test
    fun `a window rechecks before hello even if policy notification is still pending`() =
        runBlocking { exercise("own", Refresh.HELLO) }

    @Test
    fun `withdrawing and reauthorizing a window relay cannot resume its old handshake`() =
        runBlocking { exercise("own", Refresh.RESTORE) }

    private enum class Refresh { HELLO, RESTORE, WELCOME, ACK, REMOVE, OTHER, PERSONAL, SIGNED_OUT }

    private suspend fun exercise(mode: String, refresh: Refresh? = null): Unit = withTimeout(10_000L) {
        var saved: String? = null
        val consent = RdNodeConsent("account-service", { saved }, { saved = it })
        val catalog = RdTestCatalog("acct_1", consent = consent.takeIf { mode == "decline" })
        if (mode == "no_rd_node") catalog.marked = false
        val service = catalog.service
        val origin = "https://192.0.2.1:7443"
        val relay = HostRelay("a".repeat(26), listOf(if (mode == "own") origin else service.main))
        val signedIn = refresh != Refresh.SIGNED_OUT
        val instance = if (refresh == Refresh.PERSONAL) ServerInstance.official() else ServerInstance(
            key = "company", instanceId = "company", origin = "https://company.example",
            mode = InstanceMode.SELF_HOSTED, name = "Company",
        )
        val noList = InstancePolicyEvaluator.evaluate(instance, "0.10.0", 1_750_000_000_000L)
        val listed = noList.copy(hasServerRelayList = true, allowedRelayOrigins = setOf(origin, "https://other.example"))
        val policy = AtomicReference(if (signedIn && instance.isSelfHosted) listed else noList)
        fun refreshPolicy() {
            policy.set(when (refresh) {
                Refresh.PERSONAL, Refresh.SIGNED_OUT -> noList
                Refresh.OTHER -> listed.copy(allowedRelayOrigins = setOf(origin))
                else -> listed.copy(allowedRelayOrigins = emptySet())
            })
        }
        val address = DirectAddress("192.168.1.10", 4545)
        val host = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        val (client, control) = MemoryTransport.pair()
        val (data, server) = MemoryTransport.pair()
        val direct = AtomicBoolean(true)
        val ordinary = AtomicInteger()
        val dedicated = AtomicInteger()
        val canDialDirect = mode == "direct" || mode == "old-data"
        val channel = RemoteChannel(
            host = fixture.testHost(host, listOf(address)),
            client = if (signedIn) fixture.testClient else fixture.testClient.copy(account = null),
            deviceKey = { device },
            connect = {
                if (direct.getAndSet(false)) client else if (canDialDirect) data else throw IOException("Unreachable")
            },
            relay = RemoteChannel.RelayAccess(
                main = service.main,
                regions = service.takeUnless { mode == "cloud" || mode == "own" },
                token = { service.token(it) },
                isSignedIn = { signedIn && mode != "signed-out" },
                allowsOwnRelay = { url ->
                    refresh == null || InstanceEgressGuard.check(
                        url, EgressCategory.RELAY, instance, policy.get(), signedIn,
                    ) is EgressDecision.Allowed
                },
                open = { url, _ ->
                    ordinary.incrementAndGet()
                    check(mode == "own" && url.startsWith("wss://192.0.2.1:7443/"))
                    RemoteChannelReconnectTest.MemoryRelaySocket(data)
                },
                rdProbe = { _, _ -> true },
                rdOpen = { _, pin ->
                    assertEquals(catalog.pin, pin)
                    dedicated.incrementAndGet()
                    RemoteChannelReconnectTest.MemoryRelaySocket(data)
                },
            ),
        )
        val expected = binding.copy(regionId = catalog.id, generation = catalog.generation)
        val features = listOf(DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE, RD_RELAY_FEATURE)
        try {
            service.setActive(true)
            if (mode == "policy") service.setOfficialOnly(true)
            channel.start()
            val wire = fixture.acceptHostHandshake(control, host)
            val controlHello = (wire.open(control.receive()) as NoiseChannel.Message.Json).value
            assertTrue(controlHello.strList("features").take(16).containsAll(features))
            fixture.sendJson(
                control, wire, fixture.welcomeJson(
                    features = if (mode == "old-control") listOf(DATA_LANE_FEATURE) else features,
                    relay = relay, addresses = listOf(address), account = fixture.testClient.account.takeIf { signedIn },
                ),
            )
            channel.connectionState.first { it == ConnectionState.Online }
            val prepared = AtomicInteger()
            val replies = launch {
                while (true) {
                    val msg = (wire.open(control.receive()) as? NoiseChannel.Message.Json)?.value ?: continue
                    if (msg.str("type") == "rd.prepare") {
                        assertEquals(expected.message("rd.prepare"), msg)
                        prepared.incrementAndGet()
                        val preparedReply = when (mode) {
                            "host-approval-timeout" -> JsonObject(expected.message("rd.prepared") + ("reason" to JsonPrimitive("approval-timeout")))
                            "old-host-failed" -> JsonObject(expected.message("rd.prepared") + ("reason" to JsonPrimitive("failed")))
                            else -> expected.message("rd.prepared")
                        }
                        fixture.sendJson(control, wire, preparedReply)
                    }
                }
            }
            val beforeHello = refresh == Refresh.HELLO || refresh == Refresh.RESTORE
            val dataHost = launch {
                if (beforeHello) {
                    val peer = object : Transport by server {
                        override fun send(message: ByteArray) {
                            refreshPolicy()
                            if (refresh == Refresh.RESTORE) {
                                channel.relayPolicyChanged()
                                assertTrue(data.isClosed, "The pending handshake must close immediately")
                                policy.set(listed)
                                channel.relayPolicyChanged()
                            } else {
                                server.send(message)
                            }
                        }
                    }
                    fixture.acceptHostHandshake(peer, host)
                    assertTrue(runCatching { server.receive() }.isFailure, "No hello on a withdrawn relay")
                    return@launch
                }
                val ch = fixture.acceptHostHandshake(server, host)
                val hello = (ch.open(server.receive()) as NoiseChannel.Message.Json).value
                assertEquals("data", hello.str("role"))
                assertTrue(hello.strList("features").take(16).containsAll(listOf(DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE)))
                assertEquals(if (mode == "dedicated") expected.message() else null, hello.obj("rd"))
                val offered = if (mode == "old-data") listOf(DATA_LANE_FEATURE) else features
                if (refresh == Refresh.WELCOME) refreshPolicy()
                fixture.sendJson(server, ch, fixture.welcomeJson(features = offered))
                if (mode == "old-data") return@launch
                if (refresh == Refresh.WELCOME) {
                    assertTrue(runCatching { server.receive() }.isFailure, "No stream can open on a withdrawn relay")
                    return@launch
                }
                val value = (ch.open(server.receive()) as NoiseChannel.Message.Json).value
                val open = DataLaneControlMessage.fromJson(value) as DataLaneControlMessage.Open
                assertEquals(target, open.target)
                assertEquals(meta, open.meta)
                if (refresh == Refresh.ACK) refreshPolicy()
                fixture.sendJson(server, ch, DataLaneControlMessage.AckOk(open.stream, open.initWindow).toJson())
            }
            val lost = CompletableDeferred<HostRpcException>()
            val prompts = AtomicInteger()
            val consentCancelled = AtomicBoolean(false)
            val nodeApproval = windowNodeApproval {
                prompts.incrementAndGet()
                if (mode == "approval-timeout") {
                    try {
                        awaitCancellation()
                    } finally {
                        consentCancelled.set(true)
                    }
                }
                if (mode == "background") channel.setForeground(false)
                mode != "decline"
            }
            suspend fun openWindow() = runCatching {
                ClientDataLane.openComputerLive(
                    channel, viewerId,
                    approveNode = nodeApproval(),
                    onClose = { lost.complete(it) },
                    consentTimeoutMs = if (mode == "approval-timeout") 50L else RD_APPROVAL_TIMEOUT_MS,
                )
            }
            val result = openWindow()
            if (beforeHello || refresh == Refresh.WELCOME || refresh == Refresh.ACK) {
                assertTrue(result.isFailure)
                dataHost.join()
                assertTrue(data.isClosed)
                assertEquals(ConnectionState.Online, channel.connectionState.value)
            } else when (mode) {
                "direct", "own", "dedicated" -> {
                    val (lane, stream) = result.getOrThrow()
                    try {
                        val route = when (mode) {
                            "direct" -> DataLaneRouteKind.LAN_DIRECT
                            "own" -> DataLaneRouteKind.OWN_RELAY
                            else -> DataLaneRouteKind.RD_RELAY
                        }
                        assertEquals(route, lane.routeKind)
                        assertEquals(1, lane.activeStreams)
                        val refused = runCatching { lane.openStream(target, meta = meta, timeoutMs = 100) }.exceptionOrNull()
                        assertEquals("forbidden", (refused as? HostRpcException)?.code)
                        if (refresh != null) {
                            refreshPolicy()
                            channel.relayPolicyChanged()
                            if (mode == "own" && refresh == Refresh.REMOVE) {
                                assertTrue(lane.isClosed)
                                assertTrue(lane.rdWithdrawn)
                            } else {
                                assertFalse(lane.isClosed)
                                assertEquals(1, lane.activeStreams)
                            }
                            assertEquals(ConnectionState.Online, channel.connectionState.value)
                            assertFalse(control.isClosed)
                        }
                        if (mode == "dedicated") {
                            service.setOfficialOnly(true)
                            val revoked = lost.await()
                            assertNotNull(revoked.dataLaneAttempts)
                            assertEquals("policy", revoked.computerLiveReason)
                            while (!lane.isClosed) delay(5)
                        }
                    } finally {
                        stream.cancel()
                        lane.close()
                    }
                }
                else -> {
                    val failure = result.exceptionOrNull() as HostRpcException
                    val reason = when (mode) {
                        "old-control", "old-data" -> "update_host"
                        "policy", "signed-out", "no_rd_node" -> mode
                        "background", "old-host-failed" -> "host_offline"
                        "decline" -> "relay_declined"
                        "approval-timeout", "host-approval-timeout" -> "relay_approval_timeout"
                        else -> "relay_restricted"
                    }
                    assertEquals(reason, failure.computerLiveReason, mode)
                    if (mode == "approval-timeout" || mode == "host-approval-timeout") {
                        assertEquals(DataLaneAttempts.Relay.APPROVAL_TIMEOUT, failure.dataLaneAttempts?.relay, mode)
                    }
                    if (mode == "old-host-failed") {
                        assertEquals(DataLaneAttempts.Relay.NODE_FAILED, failure.dataLaneAttempts?.relay, mode)
                    }
                    if (mode == "approval-timeout") {
                        assertTrue(consentCancelled.get())
                    }
                    if (!mode.startsWith("old") || mode == "old-host-failed") assertNotNull(failure.dataLaneAttempts)
                }
            }
            if (mode == "decline") {
                // Same page and catalog. Another viewer can grant this node between resumes.
                assertTrue(openWindow().isFailure)
                assertEquals(1, prompts.get())
                val grant = requireNotNull(service.rdGrant())
                consent.remember(catalog.account, grant) { service.isRdGrantCurrent(grant) }
                assertTrue(consent.approved(catalog.account, grant))
                assertTrue(openWindow().isFailure)
                assertEquals(0, prepared.get())
            }
            if (mode == "decline" || mode == "approval-timeout") assertEquals(1, prompts.get())
            assertEquals(if (mode == "own") 1 else 0, ordinary.get())
            assertEquals(
                if (mode == "dedicated" || mode == "host-approval-timeout" || mode == "old-host-failed") 1 else 0,
                prepared.get(),
            )
            assertEquals(if (mode == "dedicated") 1 else 0, dedicated.get())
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
}
