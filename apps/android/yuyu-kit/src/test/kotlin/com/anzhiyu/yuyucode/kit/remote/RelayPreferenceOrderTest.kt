package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strList
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * What a computer is told of this device's relay preference when the preference changes, or the
 * connection drops, after the message was worked out and before it is sent.
 */
class RelayPreferenceOrderTest {

    private val peer = RemoteChannelReconnectTest()
    private val older = listOf("hk-1", "sh-1")
    private val newer = listOf("sg-1", "hk-1")

    /**
     * Runs once, while the region service works a message out. The service is busy then, so what this asks
     * of it is answered right after, and with [InlineDispatcher] before the channel has the message.
     */
    private val onWorkingOut = AtomicReference<(() -> Unit)?>(null)

    @Test
    fun `a preference that changes while an older one is on its way reaches the computer last`(): Unit = runBlocking {
        withRegions { regions, scope ->
            val computer = Computer(regions, scope)
            // On one thread, the change is followed as far as it can go before the older message goes out.
            val channel = computer.channel(InlineDispatcher)
            onWorkingOut.set {
                scope.launch(InlineDispatcher) { regions.setPreference(RelayPreference.Official("sg-1")) }
            }
            try {
                computer.start(channel)
                withTimeoutOrNull(5_000L) { while (computer.told(1).size < 2) delay(10L) }
                assertEquals(listOf(older, newer), computer.told(1))
            } finally {
                channel.stop()
            }
        }
    }

    @Test
    fun `an older preference held up past a drop reaches neither the next connection nor another computer`(): Unit = runBlocking {
        withRegions { regions, scope ->
            val computer = Computer(regions, scope)
            val other = Computer(regions, scope)
            val channel = computer.channel()
            val otherChannel = other.channel()
            val held = CountDownLatch(1)
            val goOn = CountDownLatch(1)
            onWorkingOut.set {
                scope.launch(InlineDispatcher) {
                    // Once answered, this is on the thread that is about to send the older message, and stops it.
                    regions.currentPreference()
                    held.countDown()
                    goOn.await(10, TimeUnit.SECONDS)
                }
            }
            try {
                computer.start(channel)
                assertTrue(held.await(5, TimeUnit.SECONDS))
                regions.setPreference(RelayPreference.Official("sg-1"))
                other.start(otherChannel)
                withTimeout(5_000L) { while (other.told(1).isEmpty()) delay(10L) }
                computer.hangUp()
                withTimeout(5_000L) {
                    while (computer.connections < 2 || channel.connectionState.value !is ConnectionState.Online) delay(10L)
                }
                goOn.countDown()
                withTimeout(5_000L) { while (computer.told(2).isEmpty()) delay(10L) }
                assertEquals(listOf(newer), computer.told(2))
                assertEquals(listOf(newer), other.told(1))
            } finally {
                goOn.countDown()
                channel.stop()
                otherChannel.stop()
            }
        }
    }

    @Test
    fun `a connected computer is told again only once a leg to a sponsor node changes`() = YuyuNodesTest().withProNodes(sameList = true) { f, _ ->
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val computer = Computer(f.service, scope)
        val channel = computer.channel()
        fun legs(first: Int, second: Int) = mapOf(f.id to first, f.secondId to second)
        try {
            computer.start(channel)
            withTimeoutOrNull(5_000L) { while (computer.legs(1).isEmpty()) delay(10L) }
            assertEquals(listOf(legs(50, 30)), computer.legs(1))

            // The main relay's round trip changes, but no leg to a sponsor node.
            f.ping = { mapOf(f.ordinary to 50, f.secondOrdinary to 30, f.main to 101)[it] }
            f.service.measureAll()
            delay(100L)
            // The order of the nodes stays as it was.
            f.ping = { mapOf(f.ordinary to 50, f.secondOrdinary to 32, f.main to 101)[it] }
            // A node that is being timed already is passed over, so ask until the new time is in.
            withTimeoutOrNull(5_000L) { while (computer.legs(1).size < 2) { f.service.measureAll(); delay(10L) } }
            assertEquals(listOf(legs(50, 30), legs(50, 32)), computer.legs(1))
        } finally {
            channel.stop()
            scope.cancel()
        }
    }

    /** Three timed nodes: the fastest two are [older], and [newer] once sg-1 is picked. */
    private suspend fun withRegions(block: suspend (regions: RelayRegionService, scope: CoroutineScope) -> Unit) {
        val roundTrips = mapOf("hk-1" to 10, "sh-1" to 90, "sg-1" to 110)
        val nodes = roundTrips.keys.joinToString(",") {
            """{"id":"$it","name":"$it","url":"https://$it.relay.kettu.test","state":"active"}"""
        }
        val seed = ByteArray(32) { 7 }
        val payload = Base64Url.encode("""{"v":1,"serial":1,"issuedAt":1763200000,"regions":[$nodes]}""".toByteArray())
        val signature = CryptoPrimitives.ed25519Sign(seed, (RelayRegions.CONTEXT + payload).toByteArray())
        val list = SignedRegionList(key = "k1", payload = payload, signature = Base64Url.encode(signature))
        val now = 1_763_200_000_000L
        val regions = RelayRegionService(
            main = "https://relay.kettu.test",
            keys = mapOf("k1" to Base64Url.encode(CryptoPrimitives.ed25519PublicKey(seed))),
            accessToken = { "oauth" },
            exchangeRelayToken = { RelayToken("kr1.1", now + 7_200_000L) },
            fetcher = AccountHttpFetcher { request ->
                when {
                    request.url.endsWith(Relay.INFO_PATH) ->
                        AccountHttpResponse(200, """{"relay":"kettu","features":["relay-tokens","regions"]}""".toByteArray())
                    request.url.endsWith(Relay.REGIONS_PATH) -> AccountHttpResponse(200, list.toJson().toString().toByteArray())
                    else -> AccountHttpResponse(404, ByteArray(0))
                }
            },
            pinger = { node -> roundTrips.entries.first { it.key in node.origin }.value },
            nowMs = {
                // The service reads the clock for much else.
                if (onWorkingOut.get() != null && Thread.currentThread().stackTrace.any { it.methodName == "preferMessage" }) {
                    onWorkingOut.getAndSet(null)?.invoke()
                }
                now
            },
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            regions.setForeground(true)
            regions.setActive(true)
            regions.measureAll()
            regions.token()
            withTimeout(5_000L) { while (regions.preferMessage().strList("regions") != older) delay(10L) }
            block(regions, scope)
        } finally {
            scope.cancel()
            regions.close()
        }
    }

    private class Connection(val end: MemoryTransport) {
        val told = CopyOnWriteArrayList<List<String>>()
        val legs = CopyOnWriteArrayList<Map<String?, Int?>>()
    }

    /** A computer on the same network. It keeps what each connection to it was told. */
    private inner class Computer(private val regions: RelayRegionService, private val scope: CoroutineScope) {
        private val key = NoiseKeyPair.generate()
        private val ready = CompletableDeferred<Unit>()
        private val answered = CopyOnWriteArrayList<Connection>()

        val connections: Int get() = answered.size

        fun told(connection: Int): List<List<String>> = answered.getOrNull(connection - 1)?.told.orEmpty().toList()

        /** The legs of each `relay.prefer-sponsor`, by node. */
        fun legs(connection: Int): List<Map<String?, Int?>> = answered.getOrNull(connection - 1)?.legs.orEmpty().toList()

        fun hangUp() = answered.last().end.close()

        /** A channel dials first and follows changes a moment later, so the computer answers once it does both. */
        fun start(channel: RemoteChannel) {
            channel.start()
            ready.complete(Unit)
        }

        fun channel(dispatcher: CoroutineDispatcher = Dispatchers.Default): RemoteChannel {
            val deviceKey = NoiseKeyPair.generate()
            return RemoteChannel(
                host = peer.testHost(key, addresses = listOf(DirectAddress("192.168.1.63", 42420))),
                client = peer.testClient,
                deviceKey = { deviceKey },
                relay = RemoteChannel.RelayAccess(main = regions.main, token = { regions.token(it) }, regions = regions),
                timing = RemoteChannel.Timing(attemptMs = 3_000L, backoffMs = 30L, maxBackoffMs = 100L),
                dispatcher = dispatcher,
                connect = { answer() },
            )
        }

        private fun answer(): Transport {
            val (device, end) = MemoryTransport.pair()
            val connection = Connection(end).also { answered.add(it) }
            scope.launch {
                runCatching {
                    ready.await()
                    val wire = peer.acceptHostHandshake(end, key)
                    wire.open(end.receive())
                    peer.sendJson(end, wire, peer.welcomeJson(features = listOf(RelayRegions.CHANNEL_FEATURE, RelayRegions.SPONSORS_FEATURE)))
                    while (true) {
                        val message = (wire.open(end.receive()) as? NoiseChannel.Message.Json)?.value
                        if (message.str("type") == "relay.prefer") connection.told.add(message.strList("regions"))
                        if (message.str("type") == "relay.prefer-sponsor") {
                            connection.legs.add(message.arr("rtts").orEmpty().associate { it.str("id") to it.int("rtt") })
                        }
                    }
                }
            }
            return device
        }
    }
}
