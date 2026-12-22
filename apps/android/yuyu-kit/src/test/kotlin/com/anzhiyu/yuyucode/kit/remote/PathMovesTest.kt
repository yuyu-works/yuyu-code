package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test

/**
 * When a session leaves the path it is on for another one. A handshake or a ping may only have been
 * held up, so one alone makes no path slow. All of it runs on the clock of the test.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PathMovesTest {
    /** A path to the computer, which takes [ms] to answer a handshake or a ping there. */
    private class Line(val name: String, var ms: Long) {
        /** What it takes for the next ones instead. */
        val heldUp = ArrayDeque<Long>()

        /** How often this device opened it. */
        var dials = 0

        /** The computer's end of its last connection. */
        lateinit var end: MemoryTransport

        fun takes(): Long = heldUp.removeFirstOrNull() ?: ms
    }

    private val peer = RemoteChannelReconnectTest()
    private val hostKey = NoiseKeyPair.generate()
    private val deviceKey = NoiseKeyPair.generate()

    /** The relay that the device was on last, and so asks first. */
    private val here = Line(REGION, 40)
    private val there = Line(Relay.MAIN, 60)
    private val lan = Line("lan", 5)
    private lateinit var channel: RemoteChannel

    @Test
    fun `leaves a relay for two slow pings in a row, not for one`() = onTestClock {
        connect()
        // Long after the last comparison, so that slow pings are not to wait for the next.
        delay(300_000)
        assertEquals(1, there.dials)

        here.heldUp += 500L
        delay(300_000)
        assertEquals(0, here.heldUp.size)
        assertEquals(1, there.dials)
        assertEquals(here.name, path())

        here.heldUp += listOf(500L, 400L)
        delay(15_000)
        assertEquals(there.name, path())
    }

    @Test
    fun `takes a ping for slow once it has gone unanswered for as long as the slow one before it`() = onTestClock {
        connect()
        delay(300_000)
        here.heldUp += listOf(500L, NEVER)
        until { here.heldUp.size == 1 }

        delay(990)
        assertEquals(1, there.dials)
        delay(20)
        assertEquals(2, there.dials)
        delay(200)
        assertEquals(there.name, path())
    }

    @Test
    fun `compares again at once for pings that were slow while a comparison was under way`() = onTestClock {
        connect()
        delay(60_000)
        here.heldUp += listOf(500L, 500L)
        channel.networkChanged()
        delay(100)
        assertEquals(2, there.dials)
        assertEquals(here.name, path())

        delay(2_000)
        assertEquals(there.name, path())
    }

    @Test
    fun `moves to a faster relay once a second handshake shows that the first was held up`() = onTestClock {
        here.ms = 200
        there.ms = 20
        there.heldUp += 600L
        connect()
        delay(5_000)
        assertEquals(1, there.dials)
        assertEquals(here.name, path())

        delay(15_000)
        assertEquals(2, there.dials)
        assertEquals(there.name, path())
    }

    @Test
    fun `moves to an address once a second handshake shows that the first was held up`() = onTestClock {
        here.ms = 200
        there.ms = NEVER
        // The first one is late for connecting, and the second for the comparison after that.
        lan.heldUp += listOf(600L, 600L)
        connect(ADDRESS)
        delay(5_000)
        assertEquals(2, lan.dials)
        assertEquals(here.name, path())

        delay(15_000)
        assertEquals(3, lan.dials)
        assertEquals(lan.name, path())
        // It was not in doubt, so it was not tried again.
        assertEquals(1, there.dials)
    }

    @Test
    fun `tries a relay that is slow twice and then stays`() = onTestClock {
        here.ms = 200
        there.ms = 600
        connect()
        delay(600_000)
        assertEquals(2, there.dials)
        assertEquals(here.name, path())
    }

    @Test
    fun `waits after each comparison before it tries a relay in doubt again`() = onTestClock {
        here.ms = 200
        there.ms = 600
        connect()
        delay(8_000)
        channel.comparePaths()
        assertEquals(2, there.dials)
        delay(9_000)
        assertEquals(2, there.dials)
        delay(2_000)
        assertEquals(3, there.dials)
    }

    @Test
    fun `keeps the relay it came by when only the handshake there was held up`() = onTestClock {
        here.heldUp += 900L
        there.ms = 200
        connect()
        delay(60_000)
        assertEquals(1, there.dials)
        assertEquals(here.name, path())
    }

    @Test
    fun `leaves the relay it came by when the ping after the handshake is as slow`() = onTestClock {
        here.ms = 900
        there.ms = 200
        connect()
        delay(60_000)
        assertEquals(there.name, path())
    }

    @Test
    fun `compares only once the handshake it came by has been checked`() = onTestClock {
        here.heldUp += 900L
        here.ms = 300
        there.ms = 250
        connect()
        channel.comparePaths()
        assertEquals(1, there.dials)
        delay(1_000)
        assertEquals(here.name, path())
    }

    @Test
    fun `leaves a relay that goes out of service while a comparison waits for a check`() = onTestClock {
        here.heldUp += listOf(8_000L, NEVER)
        connect()
        delay(4_000)
        assertEquals(0, there.dials)
        here.end.send(OUT_OF_SERVICE)

        delay(50)
        assertEquals(1, there.dials)
        // The session moves, so it keeps this connection until the other relay has answered.
        assertFalse(here.end.isClosed)
        delay(500)
        assertEquals(there.name, path())
    }

    @Test
    fun `leaves a relay that does not answer while a comparison waits for a check`() = onTestClock {
        here.heldUp += listOf(8_000L, NEVER)
        connect()
        backgroundScope.launch { runCatching { channel.request("sessions.list", JsonObject(emptyMap())) } }
        delay(4_900)
        assertEquals(0, there.dials)
        delay(600)
        assertEquals(there.name, path())
    }

    @Test
    fun `a slow ping has no say once its connection has ended`() = onTestClock {
        connect()
        delay(300_000)
        here.heldUp += listOf(500L, NEVER)
        until { here.heldUp.isEmpty() }
        here.end.close()

        // On the other relay, which is asked first now, it is a while until the next comparison.
        delay(2_000)
        assertEquals(there.name, path())
        assertEquals(1, here.dials)
    }

    private fun onTestClock(test: suspend TestScope.() -> Unit) = runTest {
        try {
            test()
        } finally {
            // The clock goes on for as long as anything is left to run.
            channel.stop()
        }
    }

    /** Waits for [done], which takes less than a minute. */
    private suspend fun until(done: () -> Boolean) = withTimeout(60_000) { while (!done()) delay(1) }

    /** The device goes online by [here], and may dial the computer at [addresses] as well. */
    private suspend fun TestScope.connect(vararg addresses: DirectAddress) {
        val relay = HostRelay(id = Relay.hostId(hostKey.publicKey), urls = listOf(there.name, here.name))
        channel = RemoteChannel(
            host = peer.testHost(hostKey, addresses.toList(), relay).copy(lastRelay = here.name),
            client = peer.testClient,
            deviceKey = { deviceKey },
            relay = RemoteChannel.RelayAccess(
                token = { "token" },
                staggerMs = 60_000L,
                open = { url, _ ->
                    val line = if (REGION.substringAfter("//") in url) here else there
                    val socket = RemoteChannelReconnectTest.MemoryRelaySocket(serve(line, relay, addresses.toList()))
                    object : RelaySocket by socket {
                        override suspend fun receive(): RelaySocketMessage {
                            val message = socket.receive()
                            val isNotice = (message as? RelaySocketMessage.Data)?.data?.isEmpty() == true
                            return if (isNotice) RelaySocketMessage.Text("""{"type":"drain"}""") else message
                        }
                    }
                },
            ),
            nowMonotonicMs = { testScheduler.currentTime },
            dispatcher = StandardTestDispatcher(testScheduler),
            connect = { serve(lan, relay, addresses.toList()) },
        )
        channel.start()
        channel.connectionState.first { it is ConnectionState.Online }
        assertEquals(here.name, path())
    }

    /** The path that the session is on. */
    private fun path(): String? = when (val reach = channel.reachState.value) {
        is HostReach.Relay -> reach.origin
        is HostReach.Direct -> lan.name
        else -> null
    }

    /** The computer takes a connection that comes by [line]. Gives the device's end of it. */
    private fun TestScope.serve(line: Line, relay: HostRelay, addresses: List<DirectAddress>): MemoryTransport {
        val (device, end) = MemoryTransport.pair()
        line.dials += 1
        line.end = end
        backgroundScope.launch {
            runCatching {
                val far = object : Transport by end {
                    override suspend fun receive(): ByteArray = end.receive().also { delay(line.takes()) }
                }
                val wire = peer.acceptHostHandshake(far, hostKey)
                suspend fun next(): JsonElement? = (wire.open(end.receive()) as? NoiseChannel.Message.Json)?.value

                val resumed = if (next().obj("resume") == null) null else 0
                val welcome = peer.welcomeJson(resumedRequest = resumed, features = emptyList(), addresses = addresses)
                val named = Json.encodeToJsonElement(HostRelay.serializer(), relay)
                peer.sendJson(end, wire, JsonObject(welcome + ("relay" to named)))
                while (true) {
                    if (next().str("type") != "ping") continue
                    delay(line.takes())
                    peer.sendJson(end, wire, pongMessage())
                }
            }
        }
        return device
    }

    private companion object {
        const val REGION = "https://hk.yuyu-code-relay.anzhiyu.com"
        const val NEVER = Long.MAX_VALUE

        /** Stands for the word of a relay that it goes out of service. */
        val OUT_OF_SERVICE = ByteArray(0)
        val ADDRESS = DirectAddress("192.0.2.8", 4545)
    }
}
