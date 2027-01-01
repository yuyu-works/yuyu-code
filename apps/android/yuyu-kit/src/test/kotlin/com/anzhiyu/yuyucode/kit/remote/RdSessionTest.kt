package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class RdSessionTest {
    @Test fun shortcutWritesCannotQueueOrReplayOnResume(): Unit = runBlocking {
        fun shortcuts(os: String) = jsonObj("patch" to jsonObj("remoteDesktop" to jsonObj(
            "shortcuts" to jsonObj(os to listOf(jsonObj("id" to "save", "hand" to true))),
        )))
        val other = jsonObj("patch" to jsonObj("remoteDesktop" to jsonObj("enabled" to false)))
        RemoteChannelReconnectTest().checkResumedEdits("settings.update", listOf(shortcuts("mac"), shortcuts("windows")), other)
    }

    @Test fun keepsOnlyOpenedDesktopsAndCancelsThemOnTheResumedConnection() {
        for (action in listOf("resume", "close", "forgets", "no-nodes", "timeout")) exercise(action)
    }

    @Test fun withdrawalAlsoEndsADesktopWhileDisconnected() {
        for (action in listOf("sign-out", "switch", "relay-off")) exercise(action)
    }

    @Test fun companyCanWithdrawTheDesktopRelayWhileControlStaysOnLan(): Unit = runBlocking {
        for (stage in listOf("active", "handshake", "welcome", "accept", "lan")) withTimeout(5_000L) {
            val fixture = RemoteChannelReconnectTest()
            val host = NoiseKeyPair.generate()
            val device = NoiseKeyPair.generate()
            val (client, control) = MemoryTransport.pair()
            val (data, server) = MemoryTransport.pair()
            val (direct, directHost) = MemoryTransport.pair()
            val socket = RemoteChannelReconnectTest.MemoryRelaySocket(data)
            val origin = "https://relay.corp.example"
            val other = "https://other.corp.example"
            val allowed = AtomicReference(setOf(origin, other))
            val checked = AtomicReference<String?>()
            val relay = HostRelay(Relay.hostId(host.publicKey), listOf(origin))
            val lan = DirectAddress("192.168.1.8", 4545)
            val first = AtomicBoolean(true)
            val raceLan = AtomicBoolean(stage == "lan")
            val channel = RemoteChannel(
                host = fixture.testHost(host, listOf(lan)),
                client = fixture.testClient,
                deviceKey = { device },
                connect = {
                    when {
                        first.getAndSet(false) -> client
                        raceLan.getAndSet(false) -> direct
                        else -> throw java.io.IOException("No more LAN connections")
                    }
                },
                relay = RemoteChannel.RelayAccess(
                    token = { error("Unexpected token") },
                    allowed = { false },
                    allowsOwnRelay = { checked.set(it); it in allowed.get() },
                    open = { _, _ -> socket },
                ),
            )
            fun permitOnly(url: String) {
                checked.set(null)
                allowed.set(setOf(url))
                channel.relayPolicyChanged()
            }
            try {
                channel.start()
                val wire = fixture.acceptHostHandshake(control, host)
                wire.open(control.receive())
                val features = listOf(DATA_LANE_FEATURE)
                fixture.sendJson(control, wire, fixture.welcomeJson(features = features, relay = relay, addresses = listOf(lan)))
                channel.connectionState.first { it == ConnectionState.Online }
                val ended = CompletableDeferred<Unit>()
                val request = RdRelayRequest("rd_one", null) {}
                if (stage == "accept") request.accept = {
                    permitOnly(other)
                    permitOnly(origin)
                    true
                }
                val opening = async {
                    runCatching {
                        ClientDataLane.dial(
                            via = channel, rd = request,
                            onEnded = { ended.complete(Unit) },
                        )
                    }
                }
                if (stage == "lan") {
                    val directWire = fixture.acceptHostHandshake(directHost, host)
                    directWire.open(directHost.receive())
                    server.receive()
                    permitOnly(other)
                    assertTrue(socket.closed.get())
                    assertFalse(direct.isClosed)
                    fixture.sendJson(directHost, directWire, fixture.welcomeJson(features = features))
                } else if (stage == "handshake") {
                    server.receive()
                    permitOnly(other)
                    assertTrue(socket.closed.get(), "Do not wait for a handshake reply")
                    permitOnly(origin)
                    assertTrue(runCatching { server.receive() }.isFailure)
                } else {
                    val desktop = fixture.acceptHostHandshake(server, host)
                    val hello = (desktop.open(server.receive()) as NoiseChannel.Message.Json).value
                    assertEquals("data", hello.str("role"))
                    if (stage == "welcome") {
                        permitOnly(other)
                        assertTrue(socket.closed.get(), "Do not wait for welcome")
                        permitOnly(origin)
                    } else {
                        fixture.sendJson(server, desktop, fixture.welcomeJson(features = features))
                    }
                }
                val result = opening.await()
                if (stage == "lan") {
                    val lane = result.getOrThrow()
                    assertEquals(DataLaneRouteKind.LAN_DIRECT, lane.routeKind)
                    lane.close()
                } else if (stage != "active") {
                    assertTrue(result.exceptionOrNull() is HostRpcException)
                } else {
                    val lane = result.getOrThrow()
                    assertEquals(DataLaneRouteKind.OWN_RELAY, lane.routeKind)
                    permitOnly(origin)
                    assertEquals(origin, checked.get())
                    assertFalse(lane.isClosed)
                    permitOnly(other)
                    assertEquals(origin, checked.get())
                    ended.await()
                    assertTrue(lane.rdWithdrawn)
                    assertTrue(lane.isClosed)
                }
                assertTrue(socket.closed.get())
                assertEquals(HostReach.Direct(lan), channel.dataLaneContext().currentReach)
            } finally {
                channel.stop()
                directHost.close()
                server.close()
                control.close()
            }
        }
    }

    @Test fun oldHostKeepsControlOnlyForOurPreviousViewer(): Unit = runBlocking {
        for (own in listOf(true, false)) {
            val session = RemoteDesktopBinarySession("rd_start", readsReplaces = false)
            try {
                withTimeout(5_000L) {
                    val previous = requireNotNull(session.failBeforeVideo().str("viewerId"))
                    val controller = if (own) previous else "rd_other"
                    val current = session.failBeforeVideo(controller)
                    assertNotEquals(previous, current.str("viewerId"))
                    assertEquals(if (own) "control" else "view", session.failBeforeVideo().str("mode"))
                }
            } finally {
                session.close()
            }
        }
    }

    /** Return the actual control request sent to an old host, without ever going live. */
    private suspend fun RemoteDesktopBinarySession.failBeforeVideo(controller: String? = null): JsonObject = coroutineScope {
        val requests = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
        val path = createInMemoryDataLaneHarness(this) { requests.trySend(it) }
        try {
            val opening = async { openPair(path.lane, RemoteDesktopBinaryOpenParams(), owns = true, dialing = true) }
            val request = requests.receive()
            val meta = requireNotNull(request.meta)
            assertFalse("replaces" in meta)
            val control = request.accept()
            val video = requests.receive()
            if (controller != null) {
                control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                    "type" to "session.ready", "viewerId" to viewerId, "mode" to "view",
                    "activeController" to jsonObj("viewerId" to controller),
                )))
                val ready = events.receive() as RemoteDesktopBinaryInbound.Control
                assertEquals(controller, (ready.message as RemoteDesktopHostToViewerControl.SessionReady).activeController?.viewerId)
            }
            video.reject(HostRpcException("timeout", "Video timed out"))
            assertFalse(opening.await())
            meta
        } finally {
            path.close()
        }
    }

    private fun exercise(action: String): Unit = runBlocking {
        val fixture = RemoteChannelReconnectTest()
        val key = NoiseKeyPair.generate()
        val device = NoiseKeyPair.generate()
        val first = MemoryTransport.pair()
        val second = MemoryTransport.pair()
        val initial = AtomicBoolean(true)
        val enabled = AtomicBoolean(true)
        val owner = AtomicReference<String?>("acct_1")
        val relay = HostRelay("a".repeat(26), listOf(Relay.MAIN))
        val channel = RemoteChannel(
            host = fixture.testHost(key, listOf(DirectAddress("192.0.2.8", 4545))),
            clientProvider = { fixture.testClient.copy(account = owner.get()) },
            deviceKey = { device },
            relay = RemoteChannel.RelayAccess(token = { null }, allowed = { enabled.get() },
                open = { _, _ -> error("Unexpected relay") }),
            timing = RemoteChannel.Timing(resumeMs = if (action == "timeout") 200L else 60_000L),
            connect = { if (initial.getAndSet(false)) first.first else second.first },
        )
        val binding = RdRelayBinding("example", 42, "rd_one")
        val ended = CompletableDeferred<Boolean>()
        val features = listOf(DATA_LANE_FEATURE, RD_RELAY_FEATURE)
        suspend fun next(server: Transport, wire: NoiseChannel): JsonObject {
            while (true) {
                val frame = (wire.open(server.receive()) as NoiseChannel.Message.Json).value
                if (frame.str("type") == "ping") fixture.sendJson(server, wire, pongMessage())
                if (frame.str("type")?.startsWith("rd.") == true) return frame as JsonObject
            }
        }
        try {
            withTimeout(10_000L) {
                channel.start()
                val wire = fixture.acceptHostHandshake(first.second, key)
                wire.open(first.second.receive())
                fixture.sendJson(first.second, wire, fixture.welcomeJson(features = features, relay = relay))
                channel.connectionState.first { it == ConnectionState.Online }
                val ctx = channel.dataLaneContext()
                val prepared = async { channel.prepareRdRelay(binding, requireNotNull(ctx.rdSession)) {} }
                assertEquals(binding.message("rd.prepare"), next(first.second, wire))
                fixture.sendJson(first.second, wire, binding.message("rd.prepared"))
                assertNull(prepared.await())
                assertTrue(channel.keepRdViewer(ctx, binding, DataLaneRouteKind.RD_RELAY) { ended.complete(it) })
                channel.rdPunchResult(ctx, true)
                assertTrue(channel.dataLaneContext().punchFailed)
                channel.networkChanged()
                channel.rdPunchResult(ctx, true)
                assertFalse(channel.dataLaneContext().punchFailed)
                first.second.close()
                val resumed = fixture.acceptHostHandshake(second.second, key)
                resumed.open(second.second.receive())
                if (action == "timeout") {
                    assertFalse(ended.await())
                    return@withTimeout
                }
                assertTrue(channel.isRdRelayActive(binding))
                assertFalse(ended.isCompleted)
                when (action) {
                    "close" -> channel.cancelRdRelay(binding)
                    "sign-out", "switch" -> {
                        owner.set(if (action == "switch") "acct_2" else null)
                        channel.accountChanged()
                        assertTrue(ended.await())
                        return@withTimeout
                    }
                    "relay-off" -> {
                        enabled.set(false)
                        channel.relayChanged()
                        assertTrue(ended.await())
                        return@withTimeout
                    }
                }
                fixture.sendJson(second.second, resumed, fixture.welcomeJson(
                    features = features, resumedRequest = if (action == "forgets") null else 0,
                    relay = relay.takeUnless { action == "no-nodes" },
                ))
                if (action == "forgets" || action == "no-nodes") {
                    assertEquals(action == "no-nodes", ended.await())
                    return@withTimeout
                }
                if (action == "resume") {
                    while (!channel.dataLaneContext().isConnected) kotlinx.coroutines.yield()
                    assertTrue(channel.isRdRelayActive(binding))
                    channel.cancelRdRelay(binding)
                }
                assertEquals(binding.message("rd.cancel"), next(second.second, resumed))
                assertFalse(channel.isRdRelayActive(binding))
                assertFalse(ended.isCompleted)
            }
        } finally {
            channel.stop()
            first.second.close()
            second.second.close()
        }
    }
}
