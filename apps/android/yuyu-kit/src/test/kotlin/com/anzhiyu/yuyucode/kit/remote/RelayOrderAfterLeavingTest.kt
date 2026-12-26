package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.fail
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Which relay a reconnect asks first. One whose connection ended by itself comes after the others
 * for a while. One that this device left, for another network or for the background until the
 * computer gave it up, comes first again.
 */
class RelayOrderAfterLeavingTest {
    private enum class Line { UP, SILENT, BREAK_ON_CANCEL }

    private data class Dial(val number: Long, val origin: String) {
        val marker get() = "test_$number"
    }

    private val peer = RemoteChannelReconnectTest()
    private val hostKey = NoiseKeyPair.generate()
    private val deviceKey = NoiseKeyPair.generate()
    private val computer = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** What each relay does with a dial, which waits for as long as it is silent. */
    private val lines = ConcurrentHashMap<String, MutableStateFlow<Line>>()
    private val sequence = AtomicLong()
    private val interrupted = CompletableDeferred<Unit>()
    private val order = mutableListOf<String>()
    private val dialed = Channel<Dial>(Channel.UNLIMITED)
    private val sessions = Channel<Pair<Dial, Transport>>(Channel.UNLIMITED)
    private val unanswered = Channel<String>(Channel.UNLIMITED)
    private val nowMs = AtomicLong()
    private val nextHandshakeMs = AtomicLong()
    private lateinit var channel: RemoteChannel

    /** The computer's end of the connection that the session is on. */
    private var session: Transport? = null

    /** Whether the computer still answers on the connections it has. */
    @Volatile
    private var answering = true

    @Volatile
    private var atHome = true

    @AfterEach
    fun close() {
        channel.stop()
        computer.cancel()
    }

    @Test
    fun `a relay comes first again when a network change ended its connection`(): Unit = runBlocking {
        connect()
        answering = false
        changeNetwork()
        drop()
        assertEquals(REGION, reconnect())
    }

    @Test
    fun `a relay comes first again when its connection ended just before a network change`(): Unit = runBlocking {
        connect()
        for (line in lines.values) line.value = Line.SILENT
        drop()
        assertEquals(Relay.MAIN, dial())
        passes(1_000L)
        channel.networkChanged()
        assertEquals(REGION, reconnect())
    }

    @Test
    fun `a relay comes first again when the previous network goes a while after the change`(): Unit = runBlocking {
        connect()
        changeNetwork()
        passes(28_000L)
        settle()
        drop()
        assertEquals(REGION, reconnect())
    }

    @Test
    fun `a relay that ends a connection long after a network change comes after the others`(): Unit = runBlocking {
        connect()
        changeNetwork()
        passes(60_000L)
        settle()
        drop()
        assertEquals(Relay.MAIN, reconnect())
    }

    @Test
    fun `the region service counts an end long after a network change`(): Unit = runBlocking {
        val owns = listOf("https://relay-a.example.com", "https://relay-b.example.com")
        val regions = RelayRegionService(
            accessToken = { null },
            exchangeRelayToken = { error("Not asked for") },
            fetcher = AccountHttpFetcher { error("Not asked for") },
        )
        try {
            val relay = HostRelay(
                id = Relay.hostId(hostKey.publicKey),
                urls = owns,
                owns = owns.map { OwnRelayEndpoint(it) },
            )
            connect(relay, first = owns[0], regions = regions)
            changeNetwork(other = owns[1])
            passes(60_000L)
            settle()
            drop()
            assertEquals(owns[1], reconnect())
        } finally {
            regions.close()
        }
    }

    @Test
    fun `a relay whose dial a network change cut stays where it was`(): Unit = runBlocking {
        connect()
        line(Relay.MAIN).value = Line.BREAK_ON_CANCEL
        val comparing = launch { channel.comparePaths() }
        assertEquals(Relay.MAIN, dial())
        line(Relay.MAIN).value = Line.SILENT
        passes(1_000L)
        channel.networkChanged()
        soon("the interrupted comparison") {
            interrupted.await()
            comparing.join()
        }
        // networkChanged cancels the old comparison and starts another on the new network.
        // Account for that probe now and leave it unanswered until the session ends.
        assertEquals(Relay.MAIN, dial())
        settle()

        // The other relay ends its connection by itself, and nothing holds this one back.
        passes(60_000L)
        settle()
        drop()
        assertEquals(Relay.MAIN, reconnect(), order.toString())
    }

    @Test
    fun `the standby's relay comes first when a network change ended it too`(): Unit = runBlocking {
        for (relay in cloud().urls) line(relay).value = Line.SILENT
        channel = open(cloud(), addresses = listOf(DirectAddress("192.0.2.8", 4545)))
        channel.start()
        assertEquals(DIRECT, online())
        for (line in lines.values) line.value = Line.UP
        soon("the standby") { while (!channel.hasStandby) delay(5L) }
        while (dialed.tryReceive().isSuccess) Unit

        // As on leaving home: neither connection reaches the computer now.
        answering = false
        passes(1_000L)
        channel.networkChanged()
        atHome = false
        drop()
        assertEquals(REGION, reconnect())
    }

    @ParameterizedTest
    @ValueSource(longs = [0L, 1L])
    fun `a relay comes first again when the computer gave its connection up while the app was away`(resumeMs: Long): Unit =
        runBlocking {
            connect()
            answering = false
            channel.setForeground(false)
            passes(25_000L)
            line(Relay.MAIN).value = Line.SILENT
            channel.setForeground(true)
            assertEquals(Relay.MAIN, dial())
            nextHandshakeMs.set(resumeMs)
            drop()
            assertEquals(REGION, reconnect())

            // After a zero-ms handshake, even one millisecond and an unanswered ping
            // trigger a comparison. Its dial belongs to the still-live session.
            if (resumeMs > 0L) {
                assertEquals(Relay.MAIN, dial())
            }

            // The next one ends by itself.
            answering = true
            settle()
            drop()
            assertEquals(Relay.MAIN, reconnect())
        }

    @Test
    fun `a relay comes first again when its connection ended long after the app went away`(): Unit = runBlocking {
        connect()
        channel.setForeground(false)
        passes(25_000L)
        drop()
        soon("the end") { while (channel.dataLaneContext().isConnected) delay(5L) }
        channel.setForeground(true)
        assertEquals(REGION, reconnect())
    }

    @Test
    fun `a relay that ends a connection while the app is briefly away comes after the others`(): Unit = runBlocking {
        connect()
        channel.setForeground(false)
        passes(5_000L)
        drop()
        soon("the end") { while (channel.dataLaneContext().isConnected) delay(5L) }
        channel.setForeground(true)
        assertEquals(Relay.MAIN, reconnect())
    }

    @Test
    fun `a relay that ends a connection in use in the background comes after the others`(): Unit = runBlocking {
        connect()
        channel.setBackgroundKeepAlive(true)
        channel.setForeground(false)
        repeat(5) {
            passes(6_000L)
            settle()
        }
        drop()
        assertEquals(Relay.MAIN, reconnect())
    }

    @Test
    fun `a relay comes first again when the device slept too long for the computer`(): Unit = runBlocking {
        connect()
        channel.setBackgroundKeepAlive(true)
        channel.setForeground(false)
        passes(25_000L)
        // Awake again, the device sends something before it learns of the end.
        answering = false
        val asked = async { settle() }
        soon("the request") { while (unanswered.receive() != "request") Unit }
        answering = true
        drop()
        assertEquals(REGION, reconnect())
        asked.await()
    }

    /** The device goes online through [first], with [relay] as the computer's relays. */
    private suspend fun connect(
        relay: HostRelay = cloud(),
        first: String = REGION,
        regions: RelayRegionService? = null,
    ) {
        for (url in relay.urls) line(url)
        channel = open(relay, regions = regions)
        channel.start()
        val attempt = nextDial()
        assertEquals(first, attempt.origin)
        assertEquals(first, online(attempt))
        settle()
    }

    /** The device changes its network, and compares its path with the [other] relay, which says nothing. */
    private suspend fun changeNetwork(other: String = Relay.MAIN) {
        line(other).value = Line.SILENT
        passes(1_000L)
        channel.networkChanged()
        assertEquals(other, dial())
        if (answering) settle()
    }

    /** The connection that the session is on ends. */
    private fun drop() {
        session!!.close()
    }

    /** The relay asked next, through which the device is then online again. */
    private suspend fun reconnect(): String {
        val attempt = nextDial()
        for (line in lines.values) line.value = Line.UP
        assertEquals(attempt.origin, online(attempt))
        return attempt.origin
    }

    private suspend fun nextDial(): Dial = soon("a dial") {
        dialed.receive().also { order.add("dial ${it.number} ${it.origin}") }
    }

    private suspend fun dial(): String = nextDial().origin

    private suspend fun online(expected: Dial? = null): String = soon("a session for $expected") {
        val (actual, end) = sessions.receive()
        order.add("welcome ${actual.number} ${actual.origin}")
        if (expected != null) assertEquals(expected, actual, "First dial and welcome differed: $order")
        channel.welcomeState.first { it?.resume == actual.marker }
        channel.connectionState.first { it == ConnectionState.Online }
        session = end
        actual.origin
    }

    /** A request and its answer, by which all that came before has been read. */
    private suspend fun settle() {
        soon("an answer") { channel.request("echo", jsonObj("n" to 1)) }
    }

    /** Waits for [what], which takes a moment. */
    private suspend fun <T> soon(what: String, wait: suspend () -> T): T = try {
        withTimeout(5_000L) { wait() }
    } catch (e: TimeoutCancellationException) {
        fail("Waited too long for $what, events=$order", e)
    }

    /** Time passes, as it does for a device that sleeps: no timer ends any earlier. */
    private fun passes(ms: Long) {
        nowMs.addAndGet(ms)
    }

    private fun line(relay: String): MutableStateFlow<Line> = lines.computeIfAbsent(relay) { MutableStateFlow(Line.UP) }

    private fun cloud() = HostRelay(id = Relay.hostId(hostKey.publicKey), urls = listOf(Relay.MAIN, REGION))

    // One thread, so that what the channel does happens in the order it was asked for.
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun open(
        relay: HostRelay,
        addresses: List<DirectAddress> = emptyList(),
        regions: RelayRegionService? = null,
    ) = RemoteChannel(
        host = peer.testHost(hostKey, addresses, relay).copy(lastRelay = REGION),
        client = peer.testClient,
        deviceKey = { deviceKey },
        relay = RemoteChannel.RelayAccess(
            token = { "token" },
            regions = regions,
            staggerMs = 60_000L,
            open = { url, _ ->
                val origin = "https://" + url.removePrefix("wss://").substringBefore('/')
                val attempt = Dial(sequence.incrementAndGet(), origin)
                RelayLine(attempt, RemoteChannelReconnectTest.MemoryRelaySocket(serve(attempt, relay)))
            },
        ),
        timing = RemoteChannel.Timing(
            attemptMs = 3_000L,
            backoffMs = 30L,
            compareAfterMs = 60_000L,
            probeMs = 60_000L,
            promoteMs = 100L,
        ),
        // Scheduler jitter on an in-memory handshake can trigger a real path comparison.
        nowMonotonicMs = nowMs::get,
        dispatcher = Dispatchers.Default.limitedParallelism(1),
        connect = {
            if (!atHome) throw IOException("Not at home")
            serve(Dial(sequence.incrementAndGet(), DIRECT), relay)
        },
    )

    private inner class RelayLine(
        private val attempt: Dial,
        private val socket: RelaySocket,
    ) : RelaySocket by socket {
        override suspend fun open() {
            val state = line(attempt.origin)
            val breakOnCancel = state.value == Line.BREAK_ON_CANCEL
            dialed.trySend(attempt)
            if (breakOnCancel) {
                // Only this socket reports the old network's I/O failure as cancellation unwinds.
                try {
                    awaitCancellation()
                } catch (cancel: CancellationException) {
                    interrupted.complete(Unit)
                    throw IOException("The network is gone", cancel)
                }
            }
            state.first { it == Line.UP }
            socket.open()
        }
    }

    /** The computer takes a connection through a relay or directly. Gives the device's end of it. */
    private fun serve(attempt: Dial, relay: HostRelay): MemoryTransport {
        val (device, end) = MemoryTransport.pair()
        computer.launch {
            runCatching {
                val handshake = object : Transport by end {
                    override suspend fun receive() = end.receive().also { passes(nextHandshakeMs.getAndSet(0L)) }
                }
                val wire = peer.acceptHostHandshake(handshake, hostKey)
                suspend fun next(): JsonElement? = (wire.open(end.receive()) as? NoiseChannel.Message.Json)?.value

                val hello = next()
                if (hello.str("standby") == "join") {
                    peer.sendJson(end, wire, jsonObj("type" to "standby"))
                } else {
                    val welcome = peer.welcomeJson(
                        resumeToken = attempt.marker,
                        resumedRequest = if (hello.obj("resume") == null) null else 0,
                    )
                    val named = Json.encodeToJsonElement(HostRelay.serializer(), relay)
                    peer.sendJson(end, wire, JsonObject(welcome + ("relay" to named)))
                    sessions.trySend(attempt to end)
                }
                while (true) {
                    val message = next() as? JsonObject ?: continue
                    val type = message.str("type") ?: continue
                    when {
                        !answering -> unanswered.trySend(type)
                        type == "ping" -> peer.sendJson(end, wire, pongMessage())
                        type == "request" -> peer.sendJson(
                            end,
                            wire,
                            jsonObj("type" to "response", "id" to message["id"], "result" to message["params"]),
                        )
                    }
                }
            }
        }
        return device
    }

    private companion object {
        const val REGION = "https://hk.yuyu-code-relay.anzhiyu.com"
        const val DIRECT = "direct"
    }
}
