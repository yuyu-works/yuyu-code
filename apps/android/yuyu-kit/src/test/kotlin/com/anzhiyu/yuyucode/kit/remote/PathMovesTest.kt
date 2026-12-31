package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.binaryUploadRef
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.coroutines.CoroutineContext
import kotlin.random.Random

/**
 * When a session leaves the path it is on for another one. A handshake or a ping may only have been
 * held up, so one alone makes no path slow. Only optional padded pings require a known noncellular
 * network. Pairing, handshakes and session traffic still work while Android identifies the network.
 * All of it runs on the clock of the test.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PathMovesTest {
    /** A path to the computer, which takes [ms] to answer a handshake or a ping there. */
    private class Line(val name: String, var ms: Long) {
        /** What it takes for the next ones instead. */
        val heldUp = ArrayDeque<Long>()

        /** How often this device opened it. */
        var dials = 0

        /** When the pings came that this device sent there. */
        val pinged = ArrayList<Long>()

        /** Whether nothing that the computer sends comes any more. */
        var hangs = false
        val pads = ArrayList<Int>()
        var capacity = 0
        var loss = 0
        var trialDelay: Long? = null
        var loseEvery = 0
        val uploads = BinaryUploadStreamTest.MockHostUploads()
        var protocol = PROTOCOL_VERSION
        var withholdReplies = false
        var pauseWriter = false
        var joins = 0
        var hellos = 0
        var resuming = false
        var observe: ((String?) -> Unit)? = null
        var beforeWelcome: (suspend (String?) -> Unit)? = null
        var acceptsResume = true
        var onHello: (suspend (MemoryTransport) -> Boolean)? = null

        /** The computer's end of its last connection. */
        lateinit var end: MemoryTransport

        /** Has the computer send something there, behind what it sent before. */
        lateinit var say: (NoiseChannel.Message) -> Unit

        /** How long the relay takes to say that the computer is there. */
        var joinMs = 0L

        fun takes(): Long = heldUp.removeFirstOrNull() ?: ms
    }

    private val peer = RemoteChannelReconnectTest()
    private val hostKey = NoiseKeyPair.generate()
    private val deviceKey = NoiseKeyPair.generate()
    private val relayId = Relay.hostId(hostKey.publicKey)

    /** The relay that the device was on last, and so asks first. */
    private val here = Line(REGION, 40)
    private val there = Line(Relay.MAIN, 60)
    private val lan = Line("lan", 5)
    private var relays = listOf(here, there)

    /** How often the computer sends something on its own, if it does. */
    private var newsEveryMs = 0L
    private var trials = false
    private var standby = false
    private var demand = 0
    private lateinit var channel: RemoteChannel

    @Test
    fun `upload frames stay unchanged on direct and main routes and before keepalive`() {
        for (line in listOf(lan, there, here)) onTestClock {
            if (line == here) line.protocol = KEEPALIVE_VERSION - 1
            if (line == lan) connect(ADDRESS, by = lan) else connect(by = line)
            delay(200)
            val pings = line.pinged.size
            val start = currentTime
            val bytes = ByteArray(65_513) { it.toByte() }
            channel.sendBinary("file", bytes)
            assertEquals(listOf(
                "stream.open:1:65513", "bytes:1:65512", "bytes:1:1", "stream.end:1", "request:attachments.upload",
            ), line.uploads.wireOrder)
            assertEquals(pings, line.pinged.size)
            assertEquals(line.ms, currentTime - start)
        }
    }

    @Test
    fun `a short request passes an upload on a community relay`() = onTestClock {
        connect()
        delay(200)
        val sending = async { channel.sendBinary("file", ByteArray(300_000)) }
        delay(10)
        channel.request("sessions.list", jsonObj())
        sending.await()
        val wire = here.uploads.wireOrder
        assertTrue(wire.indexOf("request:sessions.list") in 1 until wire.indexOf("stream.end:1"), wire.toString())
        assertEquals("bytes:1:8185", wire[1])
    }

    @Test
    fun `two uploads share turns and cancelling one lets the other continue`() = onTestClock {
        connect()
        delay(200)
        val first = async { channel.sendBinary("a", ByteArray(300_000)) }
        val second = async {
            channel.request("attachments.add", jsonObj("bytes" to binaryUploadRef("b")), mapOf("b" to ByteArray(100_000)))
        }
        delay(10)
        val wire = here.uploads.wireOrder
        assertEquals(listOf("bytes:1:8185"), wire.filter { it.startsWith("bytes:") })
        first.cancel()
        first.join()
        delay(25)
        assertTrue(wire.contains("bytes:3:8185"))
        second.await()
        assertEquals(1, wire.count { it.startsWith("bytes:1:") })
        assertEquals(listOf(1u), here.uploads.cancelledStreams)
        assertEquals("request:attachments.add", wire.last())
    }

    @Test
    fun `twenty uploads open in order as each reply frees a slot`() = onTestClock {
        connect(by = there)
        delay(200)
        val calls = List(20) { async { channel.sendBinary("file", byteArrayOf(it.toByte())) } }
        delay(10)
        assertEquals(6, there.uploads.entries.size)
        withTimeout(2_000) { calls.forEach { it.await() } }
        assertEquals((1..39 step 2).map { it.toUInt() }, there.uploads.entries.keys.toList())
        assertTrue(there.uploads.entries.values.all { it.ended })
    }

    @Test
    fun `six uploads reserve capacity until replies or thirty seconds after posting`() = onTestClock {
        connect()
        delay(200)
        here.withholdReplies = true
        val calls = List(8) { async { channel.sendBinary("file", ByteArray(0)) } }
        delay(29_999)
        assertEquals(6, here.uploads.entries.size)
        calls[6].cancel()
        here.withholdReplies = false
        delay(200)
        assertEquals(7, here.uploads.entries.size)
        assertTrue(calls.take(6).all { it.isActive })
        calls.last().await()
        calls.forEach { it.cancel() }
    }

    @Test
    fun `a dropped relay replays the entire pending upload once on the next connection`() = onTestClock {
        connect()
        delay(200)
        val bytes = ByteArray(300_000) { it.toByte() }
        val sending = async { channel.sendBinary("file", bytes) }
        delay(10)
        here.end.close()
        withTimeout(10_000) { sending.await() }
        assertEquals(1, here.uploads.entries.getValue(1u).chunks.size)
        assertArrayEquals(bytes, there.uploads.entries.getValue(3u).buffer.toByteArray())
        assertEquals(1, there.uploads.wireOrder.count { it == "request:attachments.upload" })
    }

    @Test
    fun `a manual move restarts a waiting upload on the chosen own relay`() = onTestClock {
        val own = Line("https://own.example.com", 20)
        relays = listOf(here, own)
        connect(relay = HostRelay(id = relayId, urls = listOf(here.name), own = OwnRelayEndpoint(own.name)))
        delay(200)
        val bytes = ByteArray(1_000_000) { it.toByte() }
        val sending = async { channel.sendBinary("file", bytes) }
        delay(10)
        channel.setRelayRoutePreference(HostRelayPreference.OWN)
        withTimeout(10_000) { sending.await() }
        assertEquals(own.name, path())
        assertFalse(here.uploads.entries.getValue(1u).ended)
        val replay = own.uploads.entries.getValue(3u)
        assertEquals(8185, replay.chunks.first().size)
        assertArrayEquals(bytes, replay.buffer.toByteArray())
        assertEquals(1, own.uploads.wireOrder.count { it == "request:attachments.upload" })
    }

    @Test
    fun `a standby promotion replays the upload stalled in the old transport`() = onTestClock {
        standby = true
        lan.pauseWriter = true
        connect(ADDRESS, by = lan, relay = HostRelay(id = relayId, urls = listOf(here.name)))
        until { here.joins == 1 }
        delay(200)
        val standbySocket = here.end
        val bytes = ByteArray(300_000) { it.toByte() }
        val sending = async { channel.sendBinary("file", bytes) }
        delay(10)
        lan.end.close()
        withTimeout(10_000) { sending.await() }
        assertTrue(standbySocket === here.end)
        assertEquals(here.name, path())
        assertEquals(1, lan.uploads.entries.getValue(1u).chunks.size)
        assertArrayEquals(bytes, here.uploads.entries.getValue(3u).buffer.toByteArray())
        assertEquals(1, here.uploads.wireOrder.count { it == "request:attachments.upload" })
    }

    @Test
    fun `relay uploads preserve empty frame and twenty MiB boundaries`() = onTestClock {
        connect()
        delay(200)
        for (size in listOf(0, RemoteChannel.BYTES_PER_FRAME, MAX_UPLOAD_BYTES)) {
            val bytes = ByteArray(size) { it.toByte() }
            channel.sendBinary("file", bytes)
            val entry = here.uploads.entries.values.last()
            assertTrue(entry.ended)
            assertArrayEquals(bytes, entry.buffer.toByteArray())
        }
        val oversized = runCatching { channel.sendBinary("file", ByteArray(MAX_UPLOAD_BYTES + 1)) }
        val error = oversized.exceptionOrNull() as HostRpcException
        assertEquals("invalid_params", error.code)
        assertEquals(3, here.uploads.entries.size)
    }

    @Test
    fun `moves no more than thrice an hour between two bad lines`() = onTestClock {
        trials = true
        lan.ms = 230
        lan.capacity = 18
        lan.loss = 15
        there.ms = 250
        there.capacity = 30
        there.loss = 17
        connect(ADDRESS, by = lan, relay = HostRelay(id = relayId, urls = listOf(there.name)))
        demand = 20
        val trail = arrayListOf(path())
        repeat(3_600) {
            delay(1_000)
            if (path() != trail.last()) trail.add(path())
        }
        assertEquals(listOf(1, 16_384, 16_384, 16_384, 16_384), there.pads.take(5))
        assertTrue(trail.size - 1 in 1..3, "$trail")
    }

    @Test
    fun `moves to the path that gets it through and later returns to the quickest one`() = onTestClock {
        trials = true
        lan.ms = 230
        lan.capacity = 18
        there.ms = 520
        there.capacity = 286
        connect(ADDRESS, by = lan, relay = HostRelay(id = relayId, urls = listOf(there.name)))
        demand = 24
        delay(120_000)
        assertEquals(there.name, path())
        delay(35 * 60_000L)
        assertEquals(there.name, path())
        demand = 0
        delay(20 * 60_000L)
        assertEquals(there.name, path())
        delay(25 * 60_000L)
        assertEquals(lan.name, path())
    }

    @Test
    fun `tries a third path beside a slow standby and returns to direct after the transfer`() = onTestClock {
        trials = true
        standby = true
        lan.ms = 230
        lan.capacity = 18
        here.ms = 700
        here.capacity = 10
        there.ms = 520
        there.capacity = 286
        connect(ADDRESS, by = lan, relay = HostRelay(id = relayId, urls = listOf(here.name, there.name)))
        until { here.joins == 1 }
        demand = 24
        delay(120_000)
        assertTrue(16_384 in here.pads)
        assertTrue(16_384 in there.pads)
        assertEquals(there.name, path())
        demand = 0
        delay(20 * 60_000L)
        assertEquals(there.name, path())
        delay(25 * 60_000L)
        assertEquals(lan.name, path())
    }

    @Test
    fun `old hosts get no padded pings and still move`() = onTestClock {
        here.ms = 250
        there.ms = 40
        connect()
        delay(5_000)
        assertEquals(there.name, path())
        assertTrue(relays.all { it.pads.isEmpty() })
    }

    @Test
    fun `asks beside the session when a ping is held up`() = onTestClock {
        trials = true
        here.ms = 230
        there.ms = 300
        connect()
        delay(6_000)
        here.heldUp += 660L
        delay(12_000)
        assertTrue(here.dials > 1)
        assertTrue(here.pads.size in 1..40)
        assertTrue(there.pads.size in 1..40)
        assertEquals(here.name, path())
    }

    @Test
    fun `leaves the shorter path when its separate connection also loses packets`() = onTestClock {
        trials = true
        here.ms = 230
        there.ms = 300
        here.loseEvery = 7
        connect()
        delay(6_000)
        here.heldUp += 660L
        delay(12_000)
        assertEquals(there.name, path())
        assertTrue(here.pads.size in 1..40)
        assertTrue(there.pads.size in 1..40)
    }

    @Test
    fun `stops asking in the background and uses just the handshake on cellular`() = onTestClock {
        trials = true
        here.ms = 250
        there.ms = 40
        connect()
        until { there.pads.isNotEmpty() }
        channel.setForeground(false)
        val sent = there.pads.size
        delay(10_000)
        assertEquals(sent, there.pads.size)
        assertEquals(here.name, path())
        channel.setCellularOnly(true)
        channel.setForeground(true)
        delay(1_000)
        assertEquals(there.name, path())
        assertEquals(sent, there.pads.size)
    }

    @Test
    fun `losing network capabilities stops padded pings until noncellular service returns`() = onTestClock {
        trials = true
        here.ms = 250
        there.ms = 40
        connect()
        until { there.pads.isNotEmpty() }
        channel.setCellularOnly(null)
        val sent = there.pads.size
        delay(1_000)
        assertEquals(sent, there.pads.size)
        assertEquals(jsonObj(), channel.request("sessions.list", jsonObj()))

        channel.setCellularOnly(false)
        channel.comparePaths()
        until { path() == there.name }
        assertTrue(there.pads.size > sent)
    }

    @Test
    fun `late Wi-Fi capabilities retry the online comparison only once`() = onTestClock {
        trials = true
        here.ms = 250
        there.ms = 600
        connect()
        delay(1_000)
        channel.networkChanged(cellularOnly = null)
        delay(1_500)
        assertEquals(1, there.dials)
        assertTrue(relays.all { it.pads.isEmpty() })
        assertEquals(here.name, path())

        // Android supplies the type for the same network after the handshake-only comparison.
        there.ms = 40
        channel.setCellularOnly(false)
        delay(500)
        assertEquals(2, there.dials)
        assertTrue(there.pads.isNotEmpty())
        channel.setCellularOnly(false)
        delay(6_000)
        assertEquals(there.name, path())
        assertEquals(2, there.dials)
    }

    @Test
    fun `late unknown or cellular capabilities never start a padded trial`() = onTestClock {
        trials = true
        here.ms = 250
        there.ms = 600
        connect()
        delay(1_000)
        channel.networkChanged(cellularOnly = null)
        delay(1_500)
        there.ms = 40
        channel.setCellularOnly(null)
        delay(500)
        assertEquals(1, there.dials)
        channel.setCellularOnly(true)
        delay(1_000)
        assertEquals(1, there.dials)
        assertTrue(relays.all { it.pads.isEmpty() })
        assertEquals(here.name, path())
    }

    @Test
    fun `Wi-Fi before the first comparison leaves its timer alone`() = onTestClock {
        trials = true
        here.ms = 250
        there.ms = 40
        connect()
        channel.setCellularOnly(null)
        channel.setCellularOnly(false)
        delay(1_000)
        assertEquals(0, there.dials)
        delay(3_000)
        assertEquals(1, there.dials)
        assertTrue(there.pads.isNotEmpty())
    }

    @Test
    fun `Wi-Fi during a handshake-only comparison queues just one trial`() = onTestClock {
        trials = true
        here.ms = 250
        there.ms = 40
        there.heldUp.addLast(600L)
        connect()
        delay(1_000)
        channel.networkChanged(cellularOnly = null)
        until { there.dials == 1 }
        channel.setCellularOnly(false)
        channel.setCellularOnly(false)
        delay(100)
        assertEquals(1, there.dials)
        assertTrue(there.pads.isEmpty())
        delay(2_000)
        assertEquals(2, there.dials)
        assertTrue(there.pads.isNotEmpty())
    }

    @Test
    fun `late Wi-Fi does not retry a comparison on hosts without path trials`() = onTestClock {
        here.ms = 250
        there.ms = 600
        connect()
        delay(1_000)
        channel.networkChanged(cellularOnly = null)
        delay(1_500)
        assertEquals(1, there.dials)
        channel.setCellularOnly(false)
        delay(1_000)
        assertEquals(1, there.dials)
        assertTrue(relays.all { it.pads.isEmpty() })
    }

    @Test
    fun `a freshly paired channel on cellular compares without padded pings`() =
        compareAfterPairing(ADDRESS, cellularOnly = true)

    @Test
    fun `a freshly paired channel can use the LAN but waits for a known network to send padded pings`() =
        compareAfterPairing(DirectAddress("192.168.1.8", 4545), cellularOnly = null)

    private fun compareAfterPairing(first: DirectAddress, cellularOnly: Boolean?) = onTestClock {
        trials = true
        lan.ms = 400
        val faster = Line("forwarded", 180)
        val other = DirectAddress("192.0.2.9", 4545)
        val addresses = listOf(first, other)
        val secret = ByteArray(32) { 9 }
        val dispatcher = StandardTestDispatcher(testScheduler)
        val regions = RelayRegionService(
            accessToken = { null }, exchangeRelayToken = { error("No account") }, dispatcher = dispatcher,
        )
        regions.cellularOnly = cellularOnly
        channel = RemoteChannel(
            pairingCode = PairingCode.create(hostKey.publicKey, secret, listOf(first)),
            device = PairingDevice("Phone", "Test"),
            clientProvider = { peer.testClient },
            deviceKey = { deviceKey },
            relay = RemoteChannel.RelayAccess(token = { null }, regions = regions),
            nowMonotonicMs = { testScheduler.currentTime },
            dispatcher = dispatcher,
            connect = { address ->
                if (address == first) serve(lan, null, addresses, secret.takeIf { lan.dials == 0 })
                else serve(faster, null, addresses)
            },
        )
        val dir = Files.createTempDirectory("paired-channel").toFile()
        try {
            channel.pair()
            channel.commitPairing(KnownHostStore(dir.resolve("hosts.json")), null)
            channel.comparePaths()
            until { channel.reachState.value == HostReach.Direct(other) }
            assertTrue(faster.pads.isEmpty())
            assertTrue(lan.pads.isEmpty())
            assertEquals(jsonObj(), channel.request("sessions.list", jsonObj()))

            // On Wi-Fi the same channel can time the now faster LAN path before moving back.
            lan.ms = 5
            regions.cellularOnly = false
            channel.networkChanged(cellularOnly = false)
            until { channel.reachState.value == HostReach.Direct(first) }
            assertTrue(lan.pads.isNotEmpty())
        } finally {
            channel.stop()
            regions.close()
            dir.deleteRecursively()
        }
    }

    @Test
    fun `a draining candidate closes during the trial without taking the session`() = onTestClock {
        trials = true
        here.ms = 400
        there.ms = 30
        connect()
        until { there.pads.isNotEmpty() }
        val probe = there.end
        probe.send(OUT_OF_SERVICE)
        runCurrent()
        assertTrue(probe.isClosed)
        delay(10_000)
        assertEquals(0, there.hellos)
        assertEquals(here.name, path())
        assertEquals(1, here.hellos)
    }

    @Test
    fun `a drain during a transfer leaves the other relay trial running`() = onTestClock {
        trials = true
        here.ms = 230
        here.capacity = 18
        there.ms = 520
        there.capacity = 286
        val own = Line("https://own.example.com", 550)
        own.capacity = 286
        relays = listOf(here, there, own)
        connect(relay = HostRelay(id = relayId, urls = listOf(here.name, there.name), own = OwnRelayEndpoint(own.name)))
        demand = 24
        until { 16_384 in there.pads && 16_384 in own.pads }
        val probe = there.end
        probe.send(OUT_OF_SERVICE)
        runCurrent()
        assertTrue(probe.isClosed)
        assertFalse(own.end.isClosed)
        until { path() == own.name }
        assertEquals(0, there.hellos)
    }

    @Test
    fun `turning off sponsor nodes closes the trial before hello`() {
        val nodes = YuyuNodesTest()
        nodes.withProNodes { catalog, _ ->
            trials = true
            val main = Line(catalog.main, 300)
            val sponsors = listOf(Line(catalog.ordinary, 30), Line(catalog.secondOrdinary, 40))
            relays = listOf(main) + sponsors
            val relay = HostRelay(id = relayId, urls = listOf(main.name))
            nodes.tellDistances(catalog, peer.testHost(hostKey, emptyList(), relay).id)
            onTestClock {
                lan.ms = 900
                sponsors.forEach { it.joinMs = 5_000 }
                connect(
                    ADDRESS, by = main, relay = relay, staggerMs = 1,
                    access = RemoteChannel.RelayAccess(
                        main = main.name, token = { catalog.service.token(it) }, regions = catalog.service,
                    ),
                )
                sponsors.forEach { it.joinMs = 0 }
                until { sponsors.any { it.pads.isNotEmpty() } }
                val candidate = sponsors.first { it.pads.isNotEmpty() }
                val probe = candidate.end
                val sent = candidate.pads.size
                val directDials = lan.dials
                catalog.service.setOfficialOnly(true)
                runCurrent()
                assertTrue(probe.isClosed)
                assertTrue(lan.dials > directDials)
                delay(10_000)
                assertEquals(sent, candidate.pads.size)
                assertTrue(sponsors.all { it.hellos == 0 })
                assertEquals(main.name, path())
            }
        }
    }

    @Test
    fun `withdrawing a self hosted trial closes just that probe before hello`() = onTestClock {
        trials = true
        here.ms = 250
        val own = Line("https://own.example.com", 30)
        own.trialDelay = NEVER
        relays = listOf(here, own)
        var allowed = true
        connect(
            relay = HostRelay(relayId, listOf(here.name), own = OwnRelayEndpoint(own.name)),
            access = RemoteChannel.RelayAccess(token = { "token" }, allowsOwnRelay = { allowed }),
        )
        val active = here.end
        until { own.pads.isNotEmpty() }
        val probe = own.end
        allowed = false
        channel.accountChanged()
        runCurrent()
        assertTrue(probe.isClosed)
        assertEquals(0, own.hellos)
        assertFalse(active.isClosed)
        assertEquals(here.name, path())
    }

    @Test
    fun `a relay withdrawn between hello and welcome cannot replace the current route`() = onTestClock {
        val own = Line("https://own.example.com", 20)
        relays = listOf(here, own)
        var allowed = true
        connect(
            relay = HostRelay(relayId, listOf(here.name), own = OwnRelayEndpoint(own.name)),
            access = RemoteChannel.RelayAccess(token = { "token" }, allowsOwnRelay = { allowed }),
        )
        val active = here.end
        own.beforeWelcome = { allowed = false }
        channel.setRelayRoutePreference(HostRelayPreference.OWN)
        until { !allowed }
        runCurrent()
        assertTrue(own.end.isClosed)
        assertFalse(active.isClosed)
        assertEquals(here.name, path())
        channel.request("sessions.list", JsonObject(emptyMap()))
        assertTrue("request:sessions.list" in here.uploads.wireOrder)
    }

    @Test
    fun `a standby withdrawn during promotion leaves the same LAN connection serving requests`() = onTestClock {
        standby = true
        lan.ms = 300
        val own = Line("https://own.example.com", 15)
        own.joinMs = 500
        relays = listOf(own)
        var allowed = true
        connect(
            ADDRESS, by = lan, relay = HostRelay(relayId, emptyList(), own = OwnRelayEndpoint(own.name)),
            access = RemoteChannel.RelayAccess(token = { "token" }, allowsOwnRelay = { allowed }),
        )
        val active = lan.end
        until { own.joins == 1 }
        runCurrent()
        own.beforeWelcome = { if (it == "standby.promote") allowed = false }
        channel.comparePaths()
        runCurrent()
        assertFalse(allowed)
        assertTrue(own.end.isClosed)
        assertFalse(active.isClosed)
        assertEquals(lan.name, path())
        channel.request("sessions.list", JsonObject(emptyMap()))
        assertTrue("request:sessions.list" in lan.uploads.wireOrder)
    }

    @ParameterizedTest
    @ValueSource(booleans = [true, false])
    fun `a withdrawn move returns queued requests to the allowed relay`(resumed: Boolean) =
        withdrawAfterTakeover(promote = false, resumed = resumed)

    @ParameterizedTest
    @ValueSource(booleans = [true, false])
    fun `a withdrawn promotion returns queued requests to the LAN`(resumed: Boolean) =
        withdrawAfterTakeover(promote = true, resumed = resumed)

    private fun withdrawAfterTakeover(promote: Boolean, resumed: Boolean) = onTestClock {
        standby = promote
        val original = if (promote) lan else here
        val own = Line("https://own.example.com", 15)
        var allowed = true
        val access = RemoteChannel.RelayAccess(token = { "token" }, allowsOwnRelay = { allowed })
        if (promote) {
            lan.ms = 300
            own.joinMs = 500
            relays = listOf(own)
            connect(ADDRESS, by = lan, relay = HostRelay(relayId, emptyList(), own = OwnRelayEndpoint(own.name)), access = access)
            until { own.joins == 1 }
            runCurrent()
        } else {
            relays = listOf(here, own)
            connect(relay = HostRelay(relayId, listOf(here.name), own = OwnRelayEndpoint(own.name)), access = access)
        }
        val old = original.end
        val taken = CompletableDeferred<String?>()
        val welcome = CompletableDeferred<Unit>()
        own.beforeWelcome = { type ->
            // The host drops its previous connection before it sends the new welcome.
            old.close()
            taken.complete(type)
            welcome.await()
        }
        if (promote) launch { channel.comparePaths() } else channel.setRelayRoutePreference(HostRelayPreference.OWN)
        assertEquals(if (promote) "standby.promote" else "hello", withTimeout(2_000) { taken.await() })
        val methods = listOf("sessions.list", "projects.list")
        val queued = methods.map { method -> async { channel.request(method, jsonObj()) } }
        runCurrent()
        assertTrue(old.isClosed)
        assertTrue(queued.all { it.isActive })
        val candidate = own.end
        // The computer need not retain the old session. Neither call was posted on it.
        original.acceptsResume = resumed
        allowed = false
        // The policy notification may close the candidate first, or the welcome can arrive first.
        if (resumed) channel.relayPolicyChanged()
        welcome.complete(Unit)
        withTimeout(2_000) { for (call in queued) assertEquals(jsonObj(), call.await()) }
        assertTrue(candidate.isClosed)
        assertTrue(original.end !== old && !original.end.isClosed)
        assertEquals(2, original.hellos)
        assertEquals(original.name, path())
        assertEquals(methods.map { "request:$it" }, original.uploads.wireOrder)
        assertTrue(own.uploads.wireOrder.isEmpty())
    }

    @ParameterizedTest
    @ValueSource(booleans = [true, false])
    fun `a personal relay drain after resume hello does not probe the original connection`(supportsStandby: Boolean) = onTestClock {
        standby = supportsStandby
        val own = Line("https://own.example.com", 20)
        relays = listOf(here, own)
        connect(relay = HostRelay(relayId, listOf(here.name), own = OwnRelayEndpoint(own.name)))
        val old = here.end
        val welcome = CompletableDeferred<Unit>()
        own.beforeWelcome = { welcome.await() }
        delay(500)
        channel.setRelayRoutePreference(HostRelayPreference.OWN)
        until { own.hellos == 1 }
        assertTrue(own.resuming)
        val queued = async { channel.request("sessions.list", jsonObj()) }
        runCurrent()
        assertTrue(queued.isActive)
        val messages = mutableListOf<String?>()
        here.observe = { if (it == "ping" || it == "standby.promote" || it == "request") messages.add(it) }
        own.end.send(OUT_OF_SERVICE)
        runCurrent()
        val first = if (supportsStandby) "standby.promote" else "request"
        assertEquals(listOf(first), messages)
        if (supportsStandby) {
            here.say(NoiseChannel.Message.Json(peer.welcomeJson(resumedRequest = 0, features = FEATURES + STANDBY_FEATURE)))
        }
        assertEquals(jsonObj(), withTimeout(4_000L) { queued.await() })
        assertTrue(here.end === old)
        assertEquals(listOf("request:sessions.list"), here.uploads.wireOrder)
        assertTrue(own.uploads.wireOrder.isEmpty())
        welcome.complete(Unit)
    }

    @ParameterizedTest
    @ValueSource(booleans = [true, false])
    fun `only a fresh pong after withdrawal can release queued requests on the old connection`(answers: Boolean) = onTestClock {
        val own = Line("https://own.example.com", 20)
        relays = listOf(here, own)
        var allowed = true
        connect(
            relay = HostRelay(relayId, listOf(here.name), own = OwnRelayEndpoint(own.name)),
            access = RemoteChannel.RelayAccess(token = { "token" }, allowsOwnRelay = { allowed }),
        )
        val old = here.end
        val welcome = CompletableDeferred<Unit>()
        own.beforeWelcome = { welcome.await() }
        // The regular keepalive will go out while the host holds the welcome.
        delay(500)
        val initialPings = here.pinged.size
        channel.setRelayRoutePreference(HostRelayPreference.OWN)
        until { own.hellos == 1 }
        val queued = async { channel.request("sessions.list", jsonObj()) }
        until { here.pinged.size > initialPings }
        allowed = false
        welcome.complete(Unit)
        // The first pong was already on its way when the candidate was withdrawn.
        delay(here.ms + 1)
        assertEquals(initialPings + 2, here.pinged.size)
        assertTrue(here.uploads.wireOrder.isEmpty())
        assertTrue(queued.isActive)
        if (!answers) {
            // No close notification and no answer to the second ping. The next hello starts afresh.
            here.hangs = true
            here.acceptsResume = false
            here.beforeWelcome = { here.hangs = false }
        }
        withTimeout(4_000) { assertEquals(jsonObj(), queued.await()) }
        assertEquals(answers, old === here.end)
        assertEquals(!answers, old.isClosed)
        assertEquals(listOf("request:sessions.list"), here.uploads.wireOrder)
        assertTrue(own.uploads.wireOrder.isEmpty())
    }

    @Test
    fun `keeps a manual pick when a network change cuts its handshake short`() = onTestClock {
        trials = true
        val own = Line("https://own.example.com", 30)
        relays = listOf(here, own)
        connect(relay = HostRelay(id = relayId, urls = listOf(here.name), own = OwnRelayEndpoint(own.name)))
        // A comparison while the desktop is in use would wait unless the pick is remembered.
        openDesktop()
        own.dials = 0
        own.ms = 3_000
        channel.setRelayRoutePreference(HostRelayPreference.OWN)
        until { own.dials > 0 }
        runCurrent()
        val first = own.end
        own.ms = 30
        channel.networkChanged()
        runCurrent()
        assertTrue(first.isClosed)
        delay(500)
        assertEquals(own.name, path())
        assertTrue(own.pads.isEmpty())
    }

    @Test
    fun `cuts a trial short on drop drain silence network change or a manual pick`() {
        for (cause in Cause.entries) onTestClock {
            trials = true
            here.ms = 250
            here.hangs = false
            val own = Line("https://own.example.com", 30)
            relays = listOf(here, own)
            own.trialDelay = NEVER
            connect(relay = HostRelay(id = relayId, urls = listOf(here.name), own = OwnRelayEndpoint(own.name)))
            until { own.pads.isNotEmpty() }
            val probe = own.end
            val start = currentTime
            when (cause) {
                Cause.DROP -> here.end.close()
                Cause.DRAIN -> here.end.send(OUT_OF_SERVICE)
                Cause.UNANSWERED -> {
                    here.hangs = true
                    backgroundScope.launch { runCatching { channel.request("sessions.list", JsonObject(emptyMap())) } }
                }
                Cause.NETWORK_CHANGE -> {
                    own.trialDelay = 30
                    channel.networkChanged()
                }
                Cause.PICK -> channel.setRelayRoutePreference(HostRelayPreference.OWN)
            }
            if (cause == Cause.DROP || cause == Cause.NETWORK_CHANGE || cause == Cause.PICK) {
                // The old comparison releases the socket before even the next handshake can finish.
                runCurrent()
                assertTrue(probe.isClosed, "$cause")
            }
            until { path() == own.name }
            assertTrue(currentTime - start < (if (cause == Cause.UNANSWERED) 5_500 else cause.withinMs), "$cause")
            if (cause == Cause.PICK) {
                val sent = own.pads.size
                delay(60_000)
                assertEquals(sent, own.pads.size)
                assertEquals(own.name, path())
            }
        }
    }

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

    @Test
    fun `leaves a relay within 15 seconds once it slows, whatever the computer sends`() {
        for (everyMs in listOf(0L, 2_000L, 8_000L)) {
            val seconds = slowestMove(from = 60, to = 400, beside = 90, everyMs = everyMs)
            assertTrue(seconds <= 15, "$seconds s with something sent every $everyMs ms")
        }
    }

    @Test
    fun `leaves a relay within 40 seconds once it takes longer, though less than twice as long`() {
        for (everyMs in listOf(0L, 2_000L, 8_000L)) {
            val seconds = slowestMove(from = 150, to = 290, beside = 120, everyMs = everyMs)
            assertTrue(seconds <= 40, "$seconds s with something sent every $everyMs ms")
        }
    }

    @Test
    fun `tries another relay once when its own gets slower for good, and that is still the best`() = onTestClock {
        here.ms = 100
        there.ms = 160
        newsEveryMs = 2_000
        connect()
        delay(60_000)
        val tries = there.dials
        here.ms = 170
        delay(1_200_000)
        assertEquals(tries + 1, there.dials)
        assertEquals(here.name, path())
    }

    @Test
    fun `stays on a relay for a slow ping now and then, whatever the computer sends`() {
        here.ms = 60
        there.ms = 20
        for (everyMs in listOf(0L, 2_000L)) onTestClock {
            newsEveryMs = everyMs
            connect()
            delay(60_000)
            val tries = there.dials
            repeat(60) {
                here.heldUp += 560L
                delay(30_000)
            }
            assertEquals(0, here.heldUp.size)
            // One delay every three pings warrants a comparison, but no move without a clear gain.
            assertTrue(there.dials > tries)
            assertEquals(here.name, path())
        }
    }

    /** What pings and their answers wait behind: parts of one message, a picture, or one that the computer takes. */
    private enum class Traffic { MESSAGES, PICTURE, UPLOAD }

    @Test
    fun `stays on a relay while pings wait behind something long`() {
        there.ms = 20
        newsEveryMs = 2_000
        val text = Base64Url.encode(Random(1).nextBytes(8 * NoiseChannel.MAX_PAYLOAD))
        val message = NoiseChannel.Message.Json(jsonObj("type" to "event", "event" to jsonObj("type" to "text", "text" to text)))
        for (traffic in Traffic.entries) for (second in 0L until 12L) onTestClock {
            here.ms = 60
            connect()
            delay(60_000 + second * 1_000)
            val tries = there.dials
            when (traffic) {
                // Each takes longer than that to come, so there is always more to wait behind.
                Traffic.MESSAGES -> repeat(6) {
                    here.say(message)
                    delay(10_000)
                }
                Traffic.PICTURE -> {
                    here.ms = 1_200
                    repeat(120) {
                        here.say(NoiseChannel.Message.Bytes(1u, ByteArray(9)))
                        delay(500)
                    }
                }
                Traffic.UPLOAD -> {
                    here.ms = 1_200
                    repeat(40) {
                        here.say(NoiseChannel.Message.Json(pingMessage()))
                        delay(1_500)
                    }
                }
            }
            here.ms = 60
            delay(60_000)
            // Sustained multi-frame messages look like a backlog at an older host. It may check
            // once during the gap, but cannot move for a delayed ping.
            if (traffic == Traffic.MESSAGES) assertTrue(there.dials in tries..(tries + 1))
            else assertEquals(tries, there.dials, "$traffic after $second s")
            assertEquals(here.name, path(), "$traffic after $second s")
        }
    }

    @Test
    fun `pings a computer every ten seconds though it keeps sending`() = onTestClock {
        here.ms = 50
        newsEveryMs = 100
        connect()
        val began = currentTime
        delay(61_000)
        assertEquals(6, here.pinged.count { it > began })
    }

    @Test
    fun `pings a computer every ten seconds though one request follows another`() = onTestClock {
        here.ms = 50
        connect()
        val began = currentTime
        backgroundScope.launch {
            while (true) {
                delay(1_000)
                channel.request("sessions.list", JsonObject(emptyMap()))
            }
        }
        delay(61_000)
        assertEquals(6, here.pinged.count { it > began })
    }

    @Test
    fun `pings an idle computer no more often than it looks for a sign of life`() = onTestClock {
        here.ms = 50
        connect()
        val began = currentTime
        delay(600_000)
        // Each goes ten seconds after the answer to the one before.
        assertEquals(List(59) { 10_000L + it * 10_050L }, here.pinged.filter { it > began }.map { it - began })
    }

    @Test
    fun `gives up a computer that stops while it sends as soon as any other`() {
        newsEveryMs = 500
        for (second in 0L until 12L) onTestClock {
            here.ms = 50
            here.hangs = false
            connect()
            delay(60_000 + second * 1_000)
            // What is due by now still comes.
            runCurrent()
            here.hangs = true
            val end = here.end
            delay(14_999)
            assertFalse(end.isClosed)
            delay(2)
            assertTrue(end.isClosed)
        }
    }

    @Test
    fun `slow pings wait two minutes after a comparison that they asked for, not after any other`() = onTestClock {
        here.ms = 60
        there.ms = 600
        connect()
        delay(300_000)
        channel.comparePaths()
        val tries = there.dials
        here.heldUp += listOf(500L, 500L)
        until { there.dials > tries }

        // Neither does one meanwhile make that longer.
        delay(60_000)
        channel.comparePaths()
        assertEquals(tries + 2, there.dials)
        here.heldUp += listOf(500L, 500L)
        delay(58_000)
        assertEquals(0, here.heldUp.size)
        assertEquals(tries + 2, there.dials)
        delay(3_000)
        assertEquals(tries + 3, there.dials)
        assertEquals(here.name, path())
    }

    @Test
    fun `priority checks the pick again when the comparison dial renews expired grants`() = compareAfterRenewal(true)

    @Test
    fun `a pending pick without a renewed grant cannot block its sibling`() = compareAfterRenewal(false)

    private fun compareAfterRenewal(grantPick: Boolean) = onTestClock {
        var now = 1_797_500_100_000L
        val catalog = RdTestCatalog("reader", nowMs = { now }, dispatcher = StandardTestDispatcher(testScheduler)).apply {
            official = JsonArray(listOf(jsonObj("id" to "main", "name" to "Main", "url" to main, "state" to "active")))
            secondLoad = 0
            marked = false
            firstRouting = jsonObj("pool" to "premium", "pro" to true)
            secondRouting = jsonObj("pool" to "sponsor", "pro" to true)
        }
        val service = catalog.service
        val main = Line(catalog.main, 300)
        val premium = Line(catalog.ordinary, 120)
        val ordinary = Line(catalog.secondOrdinary, 20)
        relays = listOf(main, premium, ordinary)
        val policy = RelayPolicy(mode = RelayRoutingMode.PRIORITY, order = listOf("community"))
        val relay = HostRelay(id = relayId, urls = listOf(main.name), policy = policy)
        val hostId = peer.testHost(hostKey, emptyList(), relay).id
        try {
            service.setActive(true)
            service.setForeground(true)
            runCurrent()
            YuyuNodesTest().tellDistances(catalog, hostId)
            service.setPreference(RelayPreference.Official(catalog.id))
            var tokenCalls = 0
            connect(
                by = premium, relay = relay,
                access = RemoteChannel.RelayAccess(
                    main = main.name, regions = service,
                    token = {
                        tokenCalls++
                        service.token(it)
                    },
                ),
            )
            service.setForeground(false)
            assertEquals(0, ordinary.dials)
            // Keep main in the race without letting it win before the sponsor can start.
            main.joinMs = NEVER
            val before = tokenCalls
            val exchanges = catalog.exchanges.get()
            catalog.grantFirst = grantPick
            now += 3_600_001
            assertNull(service.preferredOrigin(hostId, relay, true, comparing = premium.name))
            val pending = service.rankedEndpoints(
                hostId, relay, includeOfficial = true, excluding = premium.name,
                lastRelay = premium.name, awaitingToken = true,
            ).single { it.origin == ordinary.name }
            assertEquals(0, pending.tier)
            assertFalse(pending.isPicked)
            assertTrue(pending.startsLate)
            assertNull(pending.token)

            // The comparison waits for the handshake check before the sponsor delay even starts.
            channel.comparePaths()
            runCurrent()
            assertEquals(before + 1, tokenCalls)
            assertEquals(exchanges + 1, catalog.exchanges.get())
            assertEquals(catalog.secondToken, service.authorizedForDial(pending)?.token)
            if (!grantPick) {
                assertNull(service.preferredOrigin(hostId, relay, true, comparing = premium.name))
                assertTrue(ordinary.dials > 0)
                assertEquals(ordinary.name, path())
                return@onTestClock
            }
            assertEquals(premium.name, service.preferredOrigin(hostId, relay, true, comparing = premium.name))
            assertEquals(0, ordinary.dials)
            assertEquals(0, main.dials)
            assertEquals(premium.name, path())

            service.setPreference(RelayPreference.Official(catalog.secondId))
            until { path() == ordinary.name }
            now += 3_600_001
            service.setPreference(RelayPreference.Official(catalog.id))
            until { path() == premium.name }

            // The last connection is no longer a pick once the computer stops listing it.
            service.hostSponsors(hostId, jsonObj(
                "type" to "relay.sponsors", "list" to catalog.sponsors().toJson(),
                "regions" to JsonArray(listOf(jsonObj("id" to catalog.secondId, "rtt" to 10))),
            ))
            now += 3_600_001
            val tries = ordinary.dials
            channel.comparePaths()
            assertTrue(ordinary.dials > tries)
        } finally {
            service.close()
        }
    }

    @Test
    fun `priority keeps a picked premium relay until the pick changes or fails`() {
        val nodes = YuyuNodesTest()
        nodes.withProNodes(ordinaryMs = 10) { catalog, _ ->
            val main = Line(catalog.main, 300)
            val premium = Line(catalog.ordinary, 120)
            val ordinary = Line(catalog.secondOrdinary, 20)
            relays = listOf(main, premium, ordinary)
            val policy = RelayPolicy(mode = RelayRoutingMode.PRIORITY, order = listOf("community"))
            val relay = HostRelay(id = relayId, urls = listOf(main.name), policy = policy)
            val hostId = peer.testHost(hostKey, emptyList(), relay).id
            nodes.tellDistances(catalog, hostId)
            val service = catalog.service
            service.setPreference(RelayPreference.Official(catalog.id))
            onTestClock {
                connect(
                    by = premium, relay = relay,
                    access = RemoteChannel.RelayAccess(main = main.name, token = { service.token(it) }, regions = service),
                )
                channel.comparePaths()
                assertEquals(0, ordinary.dials)
                assertEquals(0, main.dials)
                assertEquals(premium.name, path())

                service.setPreference(RelayPreference.Official(catalog.secondId))
                until { path() == ordinary.name }
                service.setPreference(RelayPreference.Official(catalog.id))
                until { path() == premium.name }
                assertEquals(0, main.dials)
                main.joinMs = 5_000
                premium.end.close()
                until { path() == ordinary.name }
            }
        }
    }

    @Test
    fun `an immediate drop counts the join first even when its report runs late`() {
        val nodes = YuyuNodesTest()
        nodes.withProNodes { catalog, _ ->
            val main = Line(catalog.main, 300)
            val premium = Line(catalog.ordinary, 40)
            val ordinary = Line(catalog.secondOrdinary, 200)
            relays = listOf(main, premium, ordinary)
            val relay = HostRelay(id = relayId, urls = listOf(main.name))
            val hostId = peer.testHost(hostKey, emptyList(), relay).id
            nodes.tellDistances(catalog, hostId)
            val service = catalog.service
            repeat(7) { service.dialed(premium.name, RelayAttempt.JOINED) }
            repeat(2) { service.failed(premium.name) }
            service.clearTransientCooldowns()
            onTestClock {
                val testScope = this
                val clock = StandardTestDispatcher(testScheduler)
                var holdReport = false
                var released = false
                val dispatcher = object : CoroutineDispatcher() {
                    override fun dispatch(context: CoroutineContext, block: Runnable) {
                        if (!holdReport) return clock.dispatch(context, block)
                        holdReport = false
                        testScope.launch {
                            delay(1_000)
                            released = true
                            clock.dispatch(context, block)
                        }
                    }
                }
                connect(
                    by = premium, relay = relay, dispatcher = dispatcher,
                    onJoined = { if (it == premium) holdReport = true },
                    access = RemoteChannel.RelayAccess(main = main.name, token = { service.token(it) }, regions = service),
                )
                premium.end.close()
                runCurrent()
                delay(1_001)
                assertTrue(released)
                assertTrue(service.isCoolingDown(premium.name))
                service.clearTransientCooldowns()
                // The eighth join makes this three failures among eleven outcomes.
                assertTrue(checkNotNull(service.ranked(hostId)).any { it.origin == premium.name })
            }
        }
    }

    @Test
    fun `only an unexpected drop before ten stable minutes rests the session relay`() {
        val nodes = YuyuNodesTest()
        for (stable in listOf(false, true)) nodes.withProNodes { catalog, _ ->
            val main = Line(catalog.main, 300)
            val premium = Line(catalog.ordinary, 40)
            val ordinary = Line(catalog.secondOrdinary, 200)
            relays = listOf(main, premium, ordinary)
            val relay = HostRelay(id = relayId, urls = listOf(main.name))
            val hostId = peer.testHost(hostKey, emptyList(), relay).id
            nodes.tellDistances(catalog, hostId)
            val service = catalog.service
            onTestClock {
                connect(
                    by = premium, relay = relay,
                    access = RemoteChannel.RelayAccess(main = main.name, token = { service.token(it) }, regions = service),
                )
                repeat(2) { service.failed(premium.name) }
                service.clearTransientCooldowns()
                if (stable) delay(600_000)
                premium.end.close()
                until { path() == ordinary.name || path() == main.name }
                service.clearTransientCooldowns()
                val available = checkNotNull(service.ranked(hostId)).map { it.origin }
                assertEquals(stable, premium.name in available)
            }
        }
    }

    /**
     * For Pro the premium node ranks first, though it would save too little to move for. The ordinary
     * one would save enough, so it is tried first, as the desktop does.
     */
    @Test
    fun `leaves a relay for the node worth moving to, though another ranks first`() {
        val nodes = YuyuNodesTest()
        for (mode in RelayRoutingMode.entries) nodes.withProNodes { catalog, _ ->
            val main = Line(catalog.main, 120)
            val premium = Line(catalog.ordinary, 60)
            val ordinary = Line(catalog.secondOrdinary, 40)
            relays = listOf(main, premium, ordinary)
            val policy = RelayPolicy(mode = mode, order = listOf("community"))
            val relay = HostRelay(id = relayId, urls = listOf(main.name), policy = policy)
            val hostId = peer.testHost(hostKey, emptyList(), relay).id
            // It measures the nodes by a clock of its own, so not on that of the test.
            nodes.tellDistances(catalog, hostId)
            val ranked = catalog.service.rankedEndpoints(hostId, relay, includeOfficial = true)
            assertEquals(listOf(premium, ordinary, main).map { it.name }, ranked.map { it.origin })
            assertEquals(listOf(60, 40, 110), ranked.map { it.rttMs })
            onTestClock {
                // The session begins on the main relay, as neither node has found the computer yet.
                premium.joinMs = 5_000
                ordinary.joinMs = 5_000
                connect(
                    by = main,
                    relay = relay,
                    access = RemoteChannel.RelayAccess(
                        main = main.name,
                        token = { catalog.service.token(it) },
                        regions = catalog.service,
                    ),
                    staggerMs = 1,
                )
                premium.joinMs = 0
                ordinary.joinMs = 0
                premium.dials = 0

                channel.comparePaths()
                delay(1_000)
                assertEquals(ordinary.name, path(), "$mode")
                assertEquals(0, premium.dials, "$mode")
            }
        }
    }

    @Test
    fun `stays on its relay while a desktop is open, and leaves it once that closes`() = onTestClock {
        here.ms = 250
        there.ms = 20
        connect()
        val states = states()
        val lost = CountDownLatch(1)
        val desktop = openDesktop(lost::countDown)
        repeat(20) { channel.comparePaths() }
        delay(600_000)
        assertEquals(0, there.dials)
        assertEquals(here.name, path())
        assertEquals(1, lost.count)

        channel.cancelRdRelay(desktop)
        delay(2_000)
        assertEquals(1, there.dials)
        assertEquals(there.name, path())
        // By a move, with no drop for the screens to see.
        assertEquals(listOf<ConnectionState>(ConnectionState.Online), states)
    }

    @Test
    fun `tries the other relay once a desktop closed, and stays where that is no faster`() = onTestClock {
        here.ms = 250
        there.ms = 250
        connect()
        val desktop = openDesktop()
        // The comparison that follows connecting is put off as well.
        delay(60_000)
        assertEquals(0, there.dials)

        channel.cancelRdRelay(desktop)
        delay(60_000)
        // Once, and again as its first handshake may only have been held up.
        assertEquals(2, there.dials)
        assertEquals(here.name, path())
    }

    @Test
    fun `stays on its relay while a window is shown, and leaves it once that is not`() {
        here.ms = 250
        there.ms = 20
        for (isLeft in listOf(true, false)) onTestClock {
            connect()
            channel.subscribeComputerLive("window", "session")
            delay(60_000)
            assertEquals(0, there.dials)
            assertEquals(here.name, path())

            if (isLeft) {
                channel.unsubscribeComputerLive("window")
            } else {
                val ended = jsonObj(
                    "type" to "computer.live.status", "requestId" to "window",
                    "viewerId" to "f06e5b63-86e6-430e-bcac-f9d0f065681c", "state" to "ended", "rev" to 1, "retryable" to false,
                )
                here.say(NoiseChannel.Message.Json(ended))
            }
            delay(2_000)
            assertEquals(there.name, path())
        }
    }

    /** Why the session leaves its relay though that ends a desktop. */
    private enum class Cause(val withinMs: Long) {
        DROP(2_000), DRAIN(2_000), PICK(2_000), UNANSWERED(7_000),

        /** Before the ping that follows it is given up. */
        NETWORK_CHANGE(2_500),
    }

    @Test
    fun `leaves its relay at once, though a desktop is open, for a cause that cannot wait`() {
        val own = Line("https://own.example.com", 20)
        relays = listOf(here, own)
        for (cause in Cause.entries) onTestClock {
            here.ms = 250
            here.hangs = false
            connect(relay = HostRelay(id = relayId, urls = listOf(here.name), own = OwnRelayEndpoint(own.name)))
            val lost = CountDownLatch(1)
            openDesktop(lost::countDown)
            // One is put off already, which none of these waits for.
            channel.comparePaths()
            delay(1_000)
            assertEquals(0, own.dials)

            when (cause) {
                Cause.DROP -> here.end.close()
                Cause.DRAIN -> here.end.send(OUT_OF_SERVICE)
                Cause.PICK -> channel.setRelayRoutePreference(HostRelayPreference.OWN)
                Cause.UNANSWERED -> {
                    here.hangs = true
                    backgroundScope.launch { runCatching { channel.request("sessions.list", JsonObject(emptyMap())) } }
                }
                Cause.NETWORK_CHANGE -> {
                    here.hangs = true
                    channel.networkChanged()
                    // However often it is asked to compare meanwhile.
                    backgroundScope.launch { while (true) channel.comparePaths().also { delay(500) } }
                }
            }
            delay(cause.withinMs)
            assertEquals(own.name, path(), "$cause")
            // It hears so on a thread of its own, for which the clock of the test does not wait.
            assertTrue(lost.await(10, TimeUnit.SECONDS), "$cause")
        }
    }

    @Test
    fun `waits for a desktop that opens while it tries the other relay`() = onTestClock {
        here.ms = 250
        there.ms = 100
        connect()
        backgroundScope.launch { channel.comparePaths() }
        until { there.dials == 1 }
        val desktop = openDesktop()
        delay(5_000)
        assertEquals(here.name, path())

        channel.cancelRdRelay(desktop)
        delay(2_000)
        assertEquals(there.name, path())
    }

    @Test
    fun `compares again right away when a desktop closes during a move that then fails`() = onTestClock {
        here.ms = 400
        there.ms = 20
        connect()
        val desktop = openDesktop()
        channel.comparePaths()
        delay(1_000)
        assertEquals(0, there.dials)

        val enteredMove = CompletableDeferred<Unit>()
        val failMove = CompletableDeferred<Unit>()
        there.onHello = {
            if (there.hellos == 1) {
                enteredMove.complete(Unit)
                failMove.await()
                true
            } else {
                false
            }
        }

        // Trigger an unwaitable comparison while the desktop is still open.
        here.hangs = true
        backgroundScope.launch { runCatching { channel.request("sessions.list", JsonObject(emptyMap())) } }
        withTimeout(15_000) { enteredMove.await() }
        assertEquals(1, there.dials)

        // Restore the current relay so it stays online, then close the desktop mid-move.
        here.hangs = false
        here.say(NEWS)
        channel.cancelRdRelay(desktop)
        runCurrent()

        // Fail the in-flight move handshake; the deferred comparison must run right away.
        failMove.complete(Unit)
        delay(2_000)
        assertEquals(2, there.dials)
        assertEquals(there.name, path())
    }

    @Test
    fun `does not compare again when a desktop closes after an early comparison settled on the current relay`() = onTestClock {
        here.ms = 100
        there.ms = 400
        connect()
        val desktop = openDesktop()
        channel.comparePaths()
        delay(1_000)
        assertEquals(0, there.dials)

        // Trigger an early comparison while the desktop is open, then let the current relay answer
        // before the slower probe completes so the comparison settles on the current path.
        here.hangs = true
        backgroundScope.launch { runCatching { channel.request("sessions.list", JsonObject(emptyMap())) } }
        until { there.dials == 1 }
        here.hangs = false
        here.say(NEWS)
        runCurrent()
        delay(2_000)
        assertEquals(here.name, path())
        assertEquals(1, there.dials)

        // Closing the desktop must not run another comparison from a stale deferred `putOff`.
        channel.cancelRdRelay(desktop)
        delay(2_000)
        assertEquals(1, there.dials)
        assertEquals(here.name, path())
    }

    /**
     * The most seconds until the session leaves [here] once a round trip there goes from [from] ms to
     * [to], whenever that is between two pings.
     */
    private fun slowestMove(from: Long, to: Long, beside: Long, everyMs: Long): Int {
        there.ms = beside
        newsEveryMs = everyMs
        return (0L until 12L).maxOf { second ->
            var waited = 0
            onTestClock {
                here.ms = from
                connect()
                delay(300_000 + second * 1_000)
                assertEquals(here.name, path())
                here.ms = to
                while (path() == here.name && waited < 300) {
                    delay(1_000)
                    waited += 1
                }
            }
            waited
        }
    }

    /** Opens a desktop through a node of its own, in use until it is cancelled. */
    private suspend fun openDesktop(lost: () -> Unit = {}): RdRelayBinding {
        val desktop = RdRelayBinding("example", 42, "desktop")
        assertNull(channel.prepareRdRelay(desktop, checkNotNull(channel.dataLaneContext().rdSession), lost))
        return desktop
    }

    /** What the connection has been from now on. */
    private fun TestScope.states(): List<ConnectionState> = ArrayList<ConnectionState>().also { states ->
        backgroundScope.launch { channel.connectionState.collect { states += it } }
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

    /** The device goes online by [by], and may dial the computer at [addresses] as well. */
    private suspend fun TestScope.connect(
        vararg addresses: DirectAddress,
        by: Line = here,
        relay: HostRelay = HostRelay(id = relayId, urls = listOf(there.name, here.name)),
        access: RemoteChannel.RelayAccess = RemoteChannel.RelayAccess(token = { "token" }),
        staggerMs: Long = 60_000,
        dispatcher: CoroutineDispatcher = StandardTestDispatcher(testScheduler),
        onJoined: (Line) -> Unit = {},
    ) {
        for (line in relays) line.dials = 0
        channel = RemoteChannel(
            host = peer.testHost(hostKey, addresses.toList(), relay).copy(lastRelay = by.name),
            client = peer.testClient,
            deviceKey = { deviceKey },
            relay = access.copy(
                staggerMs = staggerMs,
                open = { url, _ ->
                    val line = relays.first { it.name.substringAfter("//") in url }
                    val socket = RemoteChannelReconnectTest.MemoryRelaySocket(serve(line, relay, addresses.toList()))
                    object : RelaySocket by socket {
                        override suspend fun receive(): RelaySocketMessage {
                            val message = socket.receive()
                            if (message is RelaySocketMessage.Text && Relay.isJoined(message.text)) {
                                delay(line.joinMs)
                                onJoined(line)
                            }
                            val isNotice = (message as? RelaySocketMessage.Data)?.data?.isEmpty() == true
                            return if (isNotice) RelaySocketMessage.Text("""{"type":"drain"}""") else message
                        }
                    }
                },
            ),
            nowMonotonicMs = { testScheduler.currentTime },
            dispatcher = dispatcher,
            connect = { serve(lan, relay, addresses.toList()) },
        )
        channel.setCellularOnly(false)
        channel.start()
        channel.connectionState.first { it is ConnectionState.Online }
        assertEquals(by.name, path())
    }

    /** The path that the session is on. */
    private fun path(): String? = when (val reach = channel.reachState.value) {
        is HostReach.Relay -> reach.origin
        is HostReach.Direct -> lan.name
        else -> null
    }

    /** The computer takes a connection that comes by [line]. Gives the device's end of it. */
    private fun TestScope.serve(
        line: Line,
        relay: HostRelay?,
        addresses: List<DirectAddress>,
        psk: ByteArray? = null,
    ): MemoryTransport {
        val (device, end) = MemoryTransport.pair()
        if (line.pauseWriter) device.pause()
        line.dials += 1
        line.end = end
        backgroundScope.launch {
            runCatching {
                val far = object : Transport by end {
                    override suspend fun receive(): ByteArray = end.receive().also { delay(line.takes()) }
                }
                val wire = peer.acceptHostHandshake(far, hostKey, psk)
                suspend fun next(): JsonElement? = (wire.open(end.receive()) as? NoiseChannel.Message.Json)?.value

                val outbox = Channel<NoiseChannel.Message>(Channel.UNLIMITED)
                fun say(message: NoiseChannel.Message) {
                    if (!line.hangs) outbox.trySend(message)
                }
                line.say = ::say
                launch {
                    for (message in outbox) for ((part, frame) in wire.seal(message).withIndex()) {
                        if (part > 0) delay(PART_MS)
                        runCatching { end.send(frame) }
                    }
                }

                var hello = next()
                if (hello.str("standby") == "join") {
                    line.joins++
                    say(NoiseChannel.Message.Json(jsonObj("type" to "standby")))
                    hello = next()
                }
                val random = Random(1611)
                var free = currentTime
                while (hello.str("type") == "ping") {
                    val pad = hello.int("pad")
                    if (pad == null) {
                        delay(line.ms)
                        say(NoiseChannel.Message.Json(pongMessage()))
                        hello = next()
                        continue
                    }
                    line.pads.add(pad)
                    val cost = if (pad == 1 || line.capacity == 0) 0L else 16_000L / line.capacity
                    val lost = line.loseEvery > 0 && line.pads.size % line.loseEvery == 0
                    free = maxOf(free, currentTime + line.ms) + cost + (if (lost) line.ms + 200 else 0L)
                    val wait = line.trialDelay ?: (free - currentTime)
                    val text = Base64Url.encode(random.nextBytes(pad)).take(pad)
                    launch {
                        delay(wait)
                        say(NoiseChannel.Message.Json(jsonObj("type" to "pong", "pad" to text)))
                    }
                    hello = next()
                }
                if (hello.str("type") == "hello") {
                    line.hellos++
                    line.resuming = hello.obj("resume") != null
                    if (line.onHello?.invoke(end) == true) {
                        end.close()
                        return@runCatching
                    }
                }
                line.beforeWelcome?.invoke(hello.str("type"))
                val moving = hello.obj("resume") != null || hello.str("type") == "standby.promote"
                val resumed = if (moving && line.acceptsResume) 0 else null
                val features = buildList {
                    addAll(FEATURES)
                    if (trials) add(PATH_TRIAL_FEATURE)
                    if (standby) add(STANDBY_FEATURE)
                }
                val greeting = peer.welcomeJson(resumedRequest = resumed, features = features, addresses = addresses)
                val welcome = JsonObject(greeting + ("protocol" to JsonPrimitive(line.protocol)))
                val reply = if (relay == null) welcome else {
                    val named = Json.encodeToJsonElement(HostRelay.serializer(), relay)
                    JsonObject(welcome + ("relay" to named))
                }
                say(NoiseChannel.Message.Json(reply))
                val connectedAt = currentTime
                // A stream at the offered rate, limited by the link, on the test clock.
                if (line.capacity > 0) launch {
                    val data = NoiseChannel.Message.Bytes(1u, ByteArray(16_000))
                    while (!end.isClosed) {
                        val rate = minOf(line.capacity, demand)
                        delay(if (rate == 0) 1_000L else 16_000L / rate)
                        if (rate > 0) say(data)
                    }
                }
                if (newsEveryMs > 0) launch {
                    while (!end.isClosed) {
                        delay(newsEveryMs)
                        say(NEWS)
                    }
                }
                while (true) {
                    val uploads = line.uploads
                    val message = when (val frame = wire.open(end.receive())) {
                        is NoiseChannel.Message.Bytes -> {
                            uploads.bytes(frame.stream, frame.data)
                            continue
                        }
                        is NoiseChannel.Message.Json -> frame.value as? JsonObject ?: continue
                        null -> continue
                    }
                    line.observe?.invoke(message.str("type"))
                    when (message.str("type")) {
                        "stream.open" -> uploads.open(message.long("stream")!!, message.int("size")!!)
                        "stream.end" -> uploads.end(message.long("stream")!!.toUInt())
                        "stream.cancel" -> uploads.cancel(message.long("stream")!!.toUInt())
                        "request" -> {
                            uploads.wireOrder.add("request:${message.str("method")}")
                            if (line.withholdReplies) continue
                        }
                    }
                    val answer = when (message.str("type")) {
                        "ping" -> {
                            line.pinged += currentTime
                            if (!trials) pongMessage() else jsonObj(
                                "type" to "pong",
                                "behind" to if (demand > line.capacity) currentTime - connectedAt else 0L,
                            )
                        }
                        "request" -> jsonObj("type" to "response", "id" to message["id"], "result" to JsonObject(emptyMap()))
                        "rd.prepare" -> {
                            say(NoiseChannel.Message.Json(JsonObject(message + ("type" to JsonPrimitive("rd.prepared")))))
                            continue
                        }
                        else -> continue
                    }
                    val resend = if (line.loss > 0 && random.nextInt(100) < line.loss) line.ms + 200 else 0L
                    val latency = line.takes() + resend
                    if (message.str("type") == "ping" && uploads.entries.isNotEmpty()) {
                        // Keep reading the upload while its pong travels back.
                        launch {
                            delay(latency)
                            say(NoiseChannel.Message.Json(answer))
                        }
                    } else {
                        delay(latency)
                        say(NoiseChannel.Message.Json(answer))
                    }
                }
            }
        }
        return device
    }

    private companion object {
        const val REGION = "https://hk.yuyu-code-relay.anzhiyu.com"
        const val NEVER = Long.MAX_VALUE

        val FEATURES = listOf(DATA_LANE_FEATURE, RD_RELAY_FEATURE, COMPUTER_LIVE_FEATURE)

        /** How long after one part of a message the next comes. */
        const val PART_MS = 1_500L
        val NEWS = NoiseChannel.Message.Json(
            jsonObj("type" to "event", "event" to jsonObj("type" to "session.updated", "id" to "s-1")),
        )

        /** Stands for the word of a relay that it goes out of service. */
        val OUT_OF_SERVICE = ByteArray(0)
        val ADDRESS = DirectAddress("192.0.2.8", 4545)
    }
}
