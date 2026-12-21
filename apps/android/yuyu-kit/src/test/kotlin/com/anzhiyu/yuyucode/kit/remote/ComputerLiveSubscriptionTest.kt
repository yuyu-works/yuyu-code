package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ComputerLiveSubscriptionTest {
    private val viewer = "f06e5b63-86e6-430e-bcac-f9d0f065681c"
    private val other = "659d78b1-aa30-4b07-9d2d-bba150375355"
    private val features = listOf(DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE)

    private inner class Fixture {
        private val peer = RemoteChannelReconnectTest()
        private val key = NoiseKeyPair.generate()
        private val device = NoiseKeyPair.generate()
        private val dials = Channel<MemoryTransport>(Channel.UNLIMITED)
        private val address = DirectAddress("192.0.2.8", 4545)
        val channel = RemoteChannel(
            host = peer.testHost(key, listOf(address)),
            client = peer.testClient,
            deviceKey = { device },
            timing = RemoteChannel.Timing(returningMs = 15_000L),
            connect = {
                val (client, server) = MemoryTransport.pair()
                dials.send(server)
                client
            },
        )
        lateinit var server: MemoryTransport
        private lateinit var wire: NoiseChannel

        suspend fun welcome(capabilities: List<String>, resume: Boolean = false) {
            server = dials.receive()
            wire = peer.acceptHostHandshake(server, key)
            val hello = (wire.open(server.receive()) as NoiseChannel.Message.Json).value as JsonObject
            assertTrue(JsonPrimitive(COMPUTER_LIVE_FEATURE) in hello["features"] as JsonArray)
            assertEquals(resume, hello.containsKey("resume"))
            val token = if (resume) "second" else "first"
            peer.sendJson(server, wire, peer.welcomeJson(
                resumeToken = token, resumedRequest = if (resume) 0 else null,
                features = capabilities, addresses = listOf(address),
            ))
            // Online alone cannot distinguish a quiet resume from the original socket.
            channel.welcomeState.first { it?.resume == token }
            channel.computerLiveConnection.first { it != null }
        }

        suspend fun next(): JsonObject {
            while (true) {
                val value = (wire.open(server.receive()) as NoiseChannel.Message.Json).value
                if (value.str("type")?.startsWith("computer.live.") == true) return value as JsonObject
            }
        }

        fun status(id: String, viewerId: String? = viewer, state: String = "ready", rev: Int = 1) {
            peer.sendJson(server, wire, jsonObj(
                "type" to "computer.live.status", "requestId" to id, "viewerId" to viewerId,
                "state" to state, "rev" to rev, "retryable" to false,
                "reason" to if (state == "unavailable") "forbidden" else null,
            ))
        }
    }

    private suspend fun connected(capabilities: List<String> = features, test: suspend Fixture.() -> Unit) {
        val fixture = Fixture()
        try {
            withTimeout(15_000L) {
                fixture.channel.start()
                fixture.welcome(capabilities)
                fixture.test()
            }
        } finally {
            fixture.channel.stop()
        }
    }

    @Test
    fun `subscription requires both host features`() = runBlocking {
        for (feature in features) connected(listOf(feature)) {
            val error = runCatching { channel.subscribeComputerLive("a", "session") }.exceptionOrNull()
            assertEquals("update_host", (error as? HostRpcException)?.reason)
            assertFalse(channel.computerLiveCurrent(channel.dataLaneContext()))
        }
    }

    @Test
    fun `status renewal and release stay bound to the assigned viewer`() = runBlocking {
        connected {
            val events = channel.subscribeComputerLive("a", "session")
            assertEquals(jsonObj("type" to "computer.live.subscribe", "requestId" to "a", "sessionId" to "session"), next())
            assertFalse(channel.renewComputerLive("a"))
            status("foreign", other)
            status("a")
            assertEquals(viewer, events.receive().viewerId)
            assertTrue(channel.renewComputerLive("a"))
            assertEquals(jsonObj("type" to "computer.live.renew", "viewerId" to viewer), next())
            status("a", other, "ended", 2)
            status("a")
            assertEquals(viewer, events.receive().viewerId)
            channel.unsubscribeComputerLive("a")
            assertTrue(events.receiveCatching().isClosed)
            assertEquals(jsonObj("type" to "computer.live.unsubscribe", "viewerId" to viewer), next())
            assertFalse(channel.renewComputerLive("a"))
            val denied = channel.subscribeComputerLive("b", "session")
            assertEquals("b", next().str("requestId"))
            status("b", null, "unavailable")
            assertEquals("forbidden", denied.receive().reason)
            assertTrue(denied.receiveCatching().isClosed)
        }
    }

    @Test
    fun `leaving before the first status releases the late lease even in the background`() = runBlocking {
        connected {
            val context = channel.dataLaneContext()
            assertTrue(channel.computerLiveCurrent(context))
            val generation = channel.computerLiveConnection.value
            val visible = channel.subscribeComputerLive("visible", "one")
            next()
            status("visible")
            // Processing the second request establishes that the unconsumed ready status
            // for the first request has been queued before backgrounding.
            val cancelled = channel.subscribeComputerLive("cancelled", "two")
            next()
            status("cancelled", other)
            cancelled.receive()
            cancelled.cancel()
            assertEquals(jsonObj("type" to "computer.live.unsubscribe", "viewerId" to other), next())
            val late = channel.subscribeComputerLive("late", "two")
            next()
            channel.setForeground(false)
            assertNull(channel.computerLiveConnection.value)
            assertFalse(channel.computerLiveCurrent(context))
            assertTrue(visible.receiveCatching().isClosed)
            assertTrue(late.receiveCatching().isClosed)
            assertEquals(jsonObj("type" to "computer.live.unsubscribe", "viewerId" to viewer), next())
            status("late", other)
            assertEquals(jsonObj("type" to "computer.live.unsubscribe", "viewerId" to other), next())
            val error = runCatching { channel.subscribeComputerLive("new", "one") }.exceptionOrNull()
            assertEquals("host_offline", (error as? HostRpcException)?.reason)
            channel.setForeground(true)
            assertTrue(channel.computerLiveConnection.value != generation)
            assertFalse(channel.computerLiveCurrent(context))
            assertTrue(channel.computerLiveCurrent(channel.dataLaneContext()))
        }
    }

    @Test
    fun `quiet resume replaces the page generation and never replays a subscription`() = runBlocking {
        connected {
            channel.setForeground(false)
            channel.setForeground(true)
            val generation = channel.computerLiveConnection.value
            assertNotNull(generation)
            val old = channel.dataLaneContext()
            val events = channel.subscribeComputerLive("old", "session")
            next()
            status("old")
            events.receive()
            server.close()
            assertTrue(events.receiveCatching().isClosed)
            assertNull(channel.computerLiveConnection.value)
            assertEquals(ConnectionState.Online, channel.connectionState.value)
            welcome(features, resume = true)
            assertTrue(channel.computerLiveConnection.value != generation)
            assertFalse(channel.computerLiveCurrent(old))
            assertFalse(channel.renewComputerLive("old"))
            val current = channel.subscribeComputerLive("new", "session")
            assertEquals("new", next().str("requestId"))
            status("old")
            status("new", other)
            assertEquals(other, current.receive().viewerId)
            channel.stop()
            assertTrue(current.receiveCatching().isClosed)
        }
    }
}
