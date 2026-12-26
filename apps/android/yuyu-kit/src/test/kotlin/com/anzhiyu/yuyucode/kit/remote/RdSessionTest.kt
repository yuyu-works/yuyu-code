package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class RdSessionTest {
    @Test fun keepsOnlyOpenedDesktopsAndCancelsThemOnTheResumedConnection() {
        for (action in listOf("resume", "close", "forgets", "no-nodes", "timeout")) exercise(action)
    }

    @Test fun withdrawalAlsoEndsADesktopWhileDisconnected() {
        for (action in listOf("sign-out", "switch", "relay-off")) exercise(action)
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
