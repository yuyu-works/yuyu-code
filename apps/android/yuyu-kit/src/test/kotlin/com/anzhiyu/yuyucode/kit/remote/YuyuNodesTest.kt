package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/** A token as the account service makes one for node [id], its signature aside. */
internal fun nodeToken(id: String): String = "kr2.${Base64Url.encode("""{"n":"$id"}""".toByteArray())}.sig"

internal fun nodeTokens(ids: List<String>): Map<String, RelayToken.NodeToken> =
    ids.associateWith { RelayToken.NodeToken(token = nodeToken(it), expiresAtMs = Long.MAX_VALUE) }

/** Tokens for the nodes the relay tests list. */
internal val testNodeTokens: Map<String, RelayToken.NodeToken> =
    nodeTokens(listOf("bj-1", "good-1", "hk-1", "sg-1", "sg-pro", "sh-1", "tyo-2", "us-free"))

/** The two signed lists and the nodes' own tokens, against the relay's own `testdata/vectors.json`. */
class YuyuNodesTest {
    private val file = loadTestResourceJson("node-vectors.json")
    private val lists = file.obj("lists")!!
    private val main = lists.str("main")!!
    private val keys = file.obj("key")!!.let { mapOf(it.str("id")!! to it.str("publicKey")!!) }
    private val response = lists.obj("response")!!

    private fun signed(name: String): JsonObject =
        lists.arr("cases")!!.first { it.str("name") == name }.let { (it as JsonObject).obj("signed")!! }

    private fun vectorToken(name: String): String =
        file.arr("tokens")!!.first { it.str("name") == name }.str("token")!!

    private inner class Cloud(nodes: List<String> = listOf("gz-1", "jp-1", "s-1a2b3c4d", "s-5e6f7a8b")) {
        @Volatile var answer: JsonObject = response
        @Volatile var features = "\"relay-tokens\",\"regions\""
        val exchanges = AtomicInteger()
        val requests = CopyOnWriteArrayList<Pair<String, Map<String, String>>>()
        val clock = AtomicLong(1_797_500_100_000L)
        private val onClock = AtomicReference<(() -> Unit)?>()
        private val initialTickRead = CompletableDeferred<Unit>()
        val service = RelayRegionService(
            main = main,
            keys = keys,
            accessToken = { "access" },
            exchangeRelayToken = {
                RelayToken(
                    token = "kr1.${exchanges.incrementAndGet()}",
                    expiresAtMs = clock.get() + 3_600_000L,
                    nodeTokens = nodeTokens(nodes),
                )
            },
            fetcher = AccountHttpFetcher { req ->
                when {
                    req.url.endsWith(Relay.INFO_PATH) ->
                        AccountHttpResponse(200, """{"relay":"kettu","features":[$features]}""".toByteArray())
                    req.url.endsWith(Relay.REGIONS_PATH) -> {
                        requests.add(req.url to req.headers)
                        initialTickRead.complete(Unit)
                        AccountHttpResponse(200, answer.toString().toByteArray(), mapOf("ETag" to "\"1\""))
                    }
                    else -> AccountHttpResponse(404, ByteArray(0))
                }
            },
            pinger = { 50 },
            nowMs = {
                onClock.getAndSet(null)?.invoke()
                clock.get()
            },
        )

        /** Keeps the service busy, as a slow write of its statistics does, until [until] opens. */
        fun keepBusy(until: CountDownLatch) {
            val busy = CountDownLatch(1)
            onClock.set {
                busy.countDown()
                until.await(5, TimeUnit.SECONDS)
            }
            thread(isDaemon = true) { runBlocking { service.failed("https://elsewhere.example.com") } }
            assertTrue(busy.await(5, TimeUnit.SECONDS))
        }

        suspend fun start() {
            service.setActive(true)
            service.setForeground(true)
            // Wait for the background ticker started by setForeground(true) to enter its initial
            // region read before calling measureAll(), so the single-flight readingJob settles and
            // cannot race with later test mutations to `answer`.
            initialTickRead.await()
            service.token()
            service.measureAll()
            awaitAllMeasured(service)
        }

        suspend fun ids(): Set<String> = service.snapshot().regions.mapTo(HashSet()) { it.id }

        suspend fun endpoints(): List<RelayEndpoint> =
            service.rankedEndpoints(HOST, HostRelay(id = "a".repeat(26), urls = listOf(main)), includeOfficial = true)
    }

    private fun message(type: String, list: JsonObject, ids: List<String>): JsonObject = JsonObject(
        mapOf(
            "type" to JsonPrimitive(type),
            "list" to SignedRegionList.fromJson(list)!!.toJson(),
            "regions" to JsonArray(ids.map { JsonObject(mapOf<String, JsonElement>("id" to JsonPrimitive(it), "rtt" to JsonPrimitive(10))) }),
        ),
    )

    private val sponsorsMessage = message("relay.sponsors", response.obj("sponsors")!!, listOf("s-1a2b3c4d", "s-5e6f7a8b"))

    private suspend fun awaitAllMeasured(service: RelayRegionService) {
        val ready = CompletableDeferred<Unit>()
        coroutineScope {
            val watcher = launch(start = CoroutineStart.UNDISPATCHED) {
                service.changes().collect {
                    val snap = service.snapshot()
                    if (snap.regions.isNotEmpty() && snap.regions.all { it.origin in snap.roundTrips }) {
                        ready.complete(Unit)
                    }
                }
            }
            try {
                // Check after subscribing so no change emitted while measurements settle is missed.
                val snap = service.snapshot()
                if (snap.regions.isNotEmpty() && snap.regions.all { it.origin in snap.roundTrips }) {
                    ready.complete(Unit)
                }
                ready.await()
            } finally {
                watcher.cancel()
            }
        }
    }

    private fun withCloud(cloud: Cloud = Cloud(), test: suspend (Cloud) -> Unit) = runBlocking {
        try {
            withTimeout(10_000) {
                cloud.start()
                test(cloud)
            }
        } finally {
            cloud.service.close()
        }
    }

    @TestFactory
    fun `signed lists`(): List<DynamicTest> = lists.arr("cases")!!.map { entry ->
        entry as JsonObject
        DynamicTest.dynamicTest(entry.str("name")) {
            val sponsors = entry.str("list") == "sponsors"
            val list = SignedRegionList.fromJson(entry["signed"])?.let { RelayRegions.verify(it, main, keys, sponsors) }
            if (entry.str("expect") == "refused") {
                assertNull(list)
                return@dynamicTest
            }
            assertNotNull(list)
            assertEquals(entry.str("expect") == "ok", list!!.serial >= entry.int("newestSerial")!!)
            if (entry.str("expect") != "ok") return@dynamicTest
            assertEquals(entry.arr("regions").orEmpty().map { (it as JsonPrimitive).content }, list.regions.map { it.id })
            assertTrue(list.regions.all { it.isSponsor == sponsors })
        }
    }

    @Test
    fun `takes a token for the node it names alone`() {
        val own = vectorToken("kr2 at its sponsor node")
        fun entry(token: String) = JsonObject(mapOf("token" to JsonPrimitive(token), "expiresAt" to JsonPrimitive(1000)))
        val parsed = RelayToken.parseNodeTokens(
            JsonObject(
                mapOf(
                    "s-1a2b3c4d" to entry(own),
                    "s-5e6f7a8b" to entry(own),
                    "jp-1" to entry(vectorToken("kr1 at an official node")),
                    "gz-1" to entry(vectorToken("kr2 naming no node")),
                    "hk-1" to JsonObject(mapOf("token" to JsonPrimitive(own))),
                ),
            ),
        )
        assertEquals(setOf("s-1a2b3c4d"), parsed.keys)
    }

    @Test
    fun `reads both lists and neither costs the other when it is bad`() = withCloud { cloud ->
        assertTrue(cloud.ids().containsAll(listOf("main", "jp-1", "s-1a2b3c4d")))
        val bad = JsonObject(signed("main alone, which turns the nodes off") + ("sponsors" to signed("a bit of the sponsors' signature changed")))
        cloud.answer = bad
        cloud.service.measureAll()
        assertEquals(setOf("main"), cloud.ids().filterNot { it.startsWith("s-") }.toSet())
        assertTrue("s-1a2b3c4d" in cloud.ids())

        cloud.answer = JsonObject(
            signed("an unknown key id") + ("sponsors" to signed("an empty sponsors' list, which turns the sponsor nodes off")),
        )
        cloud.service.measureAll()
        assertEquals(setOf("main"), cloud.ids())
        // Only the main relay hears who asks, and an answer with a bad list is read whole again.
        val last = cloud.requests.last { it.first.startsWith(main) }
        assertNull(last.second["If-None-Match"])
        assertTrue(cloud.requests.filterNot { it.first.startsWith(main) }.none { "Authorization" in it.second })
    }

    @Test
    fun `gives each node its own token and skips one without`() = withCloud(Cloud(listOf("jp-1", "s-1a2b3c4d"))) { cloud ->
        cloud.service.hostRegions(HOST, message("relay.regions", response, listOf("main", "gz-1", "jp-1")))
        cloud.service.hostSponsors(HOST, sponsorsMessage)
        val endpoints = cloud.endpoints()
        for (endpoint in endpoints) {
            if (endpoint.origin == main) assertNull(endpoint.token) else assertNotNull(Relay.nodeOfToken(endpoint.token!!))
        }
        assertEquals(setOf("jp-1", "s-1a2b3c4d"), endpoints.mapNotNull { it.token?.let(Relay::nodeOfToken) }.toSet())

        // Asked for again at most once a minute, though nodes stay without one.
        while (cloud.exchanges.get() < 2) delay(5)
        cloud.endpoints()
        delay(50)
        assertEquals(2, cloud.exchanges.get())
    }

    @Test
    fun `leaves sponsor nodes out when only official ones may be used`() = withCloud { cloud ->
        val service = cloud.service
        service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
        service.hostSponsors(HOST, sponsorsMessage)
        val sponsors = service.snapshot().regions.filter { it.isSponsor }.map { it.origin }
        assertTrue(cloud.endpoints().any { it.origin in sponsors })
        assertEquals("relay.prefer-sponsor", service.preferSponsorMessage().str("type"))
        assertTrue(service.fastestActiveRegions().none { it.isSponsor })

        service.setOfficialOnly(true)
        assertTrue(cloud.endpoints().none { it.origin in sponsors })
        assertNull(service.preferSponsorMessage())
        assertTrue(service.isBarred(sponsors.first()))
        assertTrue(service.snapshot().regions.none { it.isSponsor })
        service.setOfficialOnly(false)
        assertFalse(service.isBarred(sponsors.first()))
        assertTrue(cloud.endpoints().any { it.origin in sponsors })
    }

    @Test
    fun `leaves sponsor nodes out without a relay token`() = withCloud { cloud ->
        val service = cloud.service
        val sponsor = service.snapshot().regions.first { it.isSponsor }.origin
        val endpoints = listOf(RelayEndpoint(origin = main), RelayEndpoint(origin = sponsor))
        assertEquals(listOf(main, sponsor), service.authorized(endpoints).map { it.origin })
        // The main relay takes access tokens alone from now on. It is asked beside the exchange, so
        // a call may still get a relay token before its answer is in.
        cloud.features = "\"regions\""
        cloud.clock.addAndGet(86_400_000L)
        while (service.token() != "access") {
            cloud.clock.addAndGet(3_600_000L)
            delay(10)
        }
        assertEquals(listOf(main), service.authorized(endpoints).map { it.origin })
    }

    @Test
    fun `only a boolean Pro flag promotes premium sponsors and demotes unknown pools`() {
        val fixture = RdTestCatalog("reader")
        try {
            fun ranked(pro: Any?): List<String> {
                val nodes = JsonArray(listOf(
                    JsonObject(fixture.entry() + jsonObj("pro" to pro, "pool" to "premium")),
                    JsonObject(fixture.secondEntry(0) + jsonObj("pro" to pro, "pool" to "future")),
                ))
                val body = jsonObj("v" to 1, "issuedAt" to 1, "serial" to 1, "regions" to nodes)
                val sponsors = RelayRegions.parseList(body, fixture.main, sponsors = true)!!
                val official = ListedRegion(id = "main", name = "Main", origin = fixture.main)
                val legs = (sponsors.regions + official).map { HostLegRegion(it, hostRtt = 10) }
                val rtts = mapOf(fixture.id to 90, fixture.secondId to 1, "main" to 100)
                return RelayRegions.rank(legs, { rtts[it.id] }).map { it.id }
            }
            val free = listOf(fixture.secondId, "main", fixture.id)
            assertEquals(free, ranked(null))
            assertEquals(free, ranked(false))
            assertEquals(free, ranked("true"))
            assertEquals(listOf(fixture.id, "main", fixture.secondId), ranked(true))
        } finally {
            fixture.service.close()
        }
    }

    private fun withProNodes(test: suspend (RdTestCatalog, HostRelay) -> Unit) = runBlocking {
        val fixture = RdTestCatalog("reader").apply {
            official = JsonArray(listOf(jsonObj("id" to "main", "name" to "Main", "url" to main, "state" to "active")))
            secondLoad = 0
            marked = false
            firstRouting = jsonObj("pool" to "premium", "pro" to true)
            secondRouting = jsonObj("pool" to "sponsor", "pro" to true)
            val rtts = mapOf(ordinary to 90, secondOrdinary to 1, main to 100)
            ping = { rtts[it] }
        }
        val service = fixture.service
        try {
            val initialTickRead = CompletableDeferred<Unit>()
            fixture.beforeReply = { initialTickRead.complete(Unit) }
            service.setActive(true)
            service.setForeground(true)
            withTimeout(10_000) {
                initialTickRead.await()
                fixture.beforeReply = {}
                service.token()
                service.measureAll()
                // Background measure() spawned when the catalog changes can hold `measuring` while
                // measureAll() skips those regions; wait until all visible RTTs are recorded.
                awaitAllMeasured(service)
            }
            service.hostRegions(HOST, message("relay.regions", fixture.response(), listOf("main")))
            val ids = listOf(fixture.id, fixture.secondId)
            service.hostSponsors(HOST, message("relay.sponsors", fixture.sponsors().toJson(), ids))
            test(fixture, HostRelay(id = "a".repeat(26), urls = listOf(fixture.main)))
        } finally {
            service.close()
        }
    }

    @Test
    fun `local Pro view ranks premium like official across host preferences sessions and files`() = withProNodes { f, host ->
        val service = f.service
        val expected = listOf(f.ordinary, f.main, f.secondOrdinary)
        suspend fun sessions() = service.rankedEndpoints(HOST, host, includeOfficial = true).map { it.origin }
        assertEquals(expected, sessions())
        val priority = host.copy(policy = RelayPolicy(mode = RelayRoutingMode.PRIORITY, order = listOf("community")))
        assertEquals(expected, service.rankedEndpoints(HOST, priority, includeOfficial = true).map { it.origin })
        assertEquals(expected, service.ranked(HOST)!!.map { it.origin })
        val files = service.rankedDataLaneEndpoints(HOST, host, includeOfficial = true, policy = DataLaneRelayPolicy.ANY)
        assertEquals(expected, files.endpoints.map { it.origin })
        assertEquals(JsonPrimitive(f.id), service.preferSponsorMessage().arr("regions")!!.first())
        assertEquals(f.secondId, service.rdGrant()?.id)
        service.drained(f.ordinary)
        assertEquals(listOf(f.main, f.secondOrdinary, f.ordinary), sessions())
        service.setPreference(RelayPreference.Official(f.secondId))
        assertEquals(f.secondOrdinary, sessions().first())
        service.setOfficialOnly(true)
        assertEquals(listOf(f.main), sessions())
    }

    @Test
    fun `signed host view cannot grant Pro to a free client after a refresh`() = withProNodes { f, host ->
        val forwarded = f.sponsors().toJson()
        assertEquals(f.ordinary, f.service.ranked(HOST)!!.first().origin)
        f.service.setForeground(false)
        f.session++
        f.service.setActive(true)
        f.service.token()
        assertEquals(f.secondOrdinary, f.service.ranked(HOST)!!.first().origin)
        f.firstRouting = jsonObj("pool" to "premium")
        f.secondRouting = jsonObj("pool" to "sponsor")
        val refreshTickRead = CompletableDeferred<Unit>()
        f.beforeReply = { refreshTickRead.complete(Unit) }
        f.service.setForeground(true)
        withTimeout(10_000) {
            refreshTickRead.await()
            f.beforeReply = {}
            f.service.measureAll()
            awaitAllMeasured(f.service)
        }
        f.service.hostSponsors(HOST, message("relay.sponsors", forwarded, listOf(f.id, f.secondId)))
        val expected = listOf(f.secondOrdinary, f.main, f.ordinary)
        assertEquals(expected, f.service.ranked(HOST)!!.map { it.origin })
        assertEquals(expected, f.service.rankedEndpoints(HOST, host, includeOfficial = true).map { it.origin })
    }

    @Test
    fun `premium starts before ordinary sponsors when racing without an official node`() = withProNodes { f, host ->
        val relays = f.service.rankedEndpoints(HOST, host, includeOfficial = true)
            .filter { it.isSponsor }.sortedBy { it.origin == f.ordinary }.map { it.copy(tier = 0) }
        val opened = CopyOnWriteArrayList<String>()
        RelayDial.dial(
            relays = relays, id = host.id, token = f.mainToken, timeoutMs = 2_000,
            mode = RelayRoutingMode.PRIORITY,
            open = { url, _ ->
                opened.add(url.substringAfter("//").substringBefore("/"))
                RefusingSocket(4404, CopyOnWriteArrayList())
            },
        )
        assertEquals(listOf(f.ordinary, f.secondOrdinary).map { it.substringAfter("//") }, opened.toList())
    }

    @Test
    fun `an official node goes first unless a sponsor is 30 ms faster`() {
        fun leg(id: String, sponsor: Boolean) =
            HostLegRegion(ListedRegion(id = id, name = id, origin = "https://$id.example.com", isSponsor = sponsor), hostRtt = 10)
        fun first(rtt: Int) =
            RelayRegions.rank(listOf(leg("s-1", true), leg("jp-1", false)), { if (it.id == "s-1") rtt else 100 }).first().id
        assertEquals("jp-1", first(80))
        assertEquals("s-1", first(60))
    }

    @Test
    fun `an official node of the same tier is asked before a sponsor`() = runBlocking {
        val opened = CopyOnWriteArrayList<String>()
        RelayDial.dial(
            relays = listOf(
                RelayEndpoint(origin = "https://s-1.example.com", tier = 0, isSponsor = true),
                RelayEndpoint(origin = "https://jp-1.example.com", tier = 0),
            ),
            id = "a".repeat(26),
            token = "kr1.account",
            timeoutMs = 2_000,
            mode = RelayRoutingMode.PRIORITY,
            open = { url, _ ->
                opened.add(url.substringAfter("//").substringBefore("."))
                RefusingSocket(4404, CopyOnWriteArrayList())
            },
        )
        assertEquals(listOf("jp-1", "s-1"), opened.toList())
    }

    @Test
    fun `a picked node carries sessions and files though it joins last, and hands over when it refuses`() = withCloud { cloud ->
        val service = cloud.service
        service.hostRegions(HOST, message("relay.regions", response, listOf("main", "gz-1", "jp-1")))
        service.hostSponsors(HOST, sponsorsMessage)
        val picked = service.snapshot().regions.first { it.isSponsor }
        service.setPreference(RelayPreference.Official(picked.id))
        val host = HostRelay(
            id = "a".repeat(26),
            urls = listOf(main),
            policy = RelayPolicy(mode = RelayRoutingMode.PRIORITY, order = listOf("community")),
        )
        val session = service.rankedEndpoints(HOST, host, includeOfficial = true)
        val files = service.rankedDataLaneEndpoints(HOST, host, includeOfficial = true, policy = DataLaneRelayPolicy.ANY)
        assertEquals(RelayRoutingMode.PRIORITY, files.mode)
        for (relays in listOf(session, files.endpoints)) {
            assertTrue(relays.size > 2)
            suspend fun joined(refuses: Boolean): String {
                val result = RelayDial.dial(
                    relays = relays,
                    id = host.id,
                    token = "kr1.account",
                    timeoutMs = 5_000,
                    tierStaggerMs = 4_000,
                    mode = RelayRoutingMode.PRIORITY,
                    open = { url, _ ->
                        val slow = url.startsWith("wss" + picked.origin.removePrefix("https"))
                        if (slow && refuses) RefusingSocket(4404, CopyOnWriteArrayList()) else JoiningSocket(if (slow) 300 else 0)
                    },
                )
                return (result as RelayDialResult.Joined).relay
            }
            assertEquals(picked.origin, joined(refuses = false))
            val started = System.nanoTime()
            assertTrue(joined(refuses = true) != picked.origin)
            assertTrue(System.nanoTime() - started < 2_000_000_000L)
        }
    }

    @Test
    fun `a node that joined is closed when the channel stops while its region is read`() = withCloud { cloud ->
        val host = KnownHost(
            name = "Mac",
            publicKey = NoiseKeyPair.generate().publicKey,
            relay = HostRelay(id = "a".repeat(26), urls = listOf(main)),
        )
        cloud.service.hostRegions(host.id, message("relay.regions", response, listOf("main", "jp-1")))
        val node = cloud.service.snapshot().regions.first { it.id == "jp-1" }
        cloud.service.setPreference(RelayPreference.Official(node.id))
        val deviceKey = NoiseKeyPair.generate()
        val joined = CompletableDeferred<Unit>()
        val closed = CompletableDeferred<Unit>()
        val regionRead = CountDownLatch(1)
        val channel = RemoteChannel(
            host = host,
            client = ClientInfo(version = "0.0.8", platform = "android"),
            deviceKey = { deviceKey },
            relay = RemoteChannel.RelayAccess(
                main = main,
                token = { "kr1.account" },
                regions = cloud.service,
                open = { url, _ ->
                    if (!url.startsWith("wss" + node.origin.removePrefix("https"))) {
                        RefusingSocket(4404, CopyOnWriteArrayList())
                    } else {
                        object : RelaySocket by JoiningSocket(0) {
                            override suspend fun receive(): RelaySocketMessage {
                                cloud.keepBusy(until = regionRead)
                                joined.complete(Unit)
                                return RelaySocketMessage.Text("""{"type":"joined"}""")
                            }
                            override fun close() {
                                closed.complete(Unit)
                            }
                        }
                    }
                },
            ),
        )
        try {
            channel.start()
            assertNotNull(withTimeoutOrNull(5_000) { joined.await() }, "the node was not asked")
            // Long enough for the channel to take the node over and wait for its region.
            delay(200)
            assertFalse(closed.isCompleted)
            channel.stop()
            assertNotNull(withTimeoutOrNull(2_000) { closed.await() }, "the joined node was left open")
        } finally {
            channel.stop()
            regionRead.countDown()
        }
    }

    @Test
    fun `a node refusing its token says nothing of the account`() = runBlocking {
        for (code in listOf(4401, 4403)) {
            val seen = CopyOnWriteArrayList<RelayAttempt>()
            val sent = CopyOnWriteArrayList<String>()
            val result = RelayDial.dial(
                relays = listOf(RelayEndpoint(origin = "https://node.example.com", token = nodeToken("jp-1"))),
                id = "a".repeat(26),
                token = "kr1.account",
                timeoutMs = 2_000,
                open = { _, _ -> RefusingSocket(code, sent) },
                attempted = { _, attempt -> seen.add(attempt) },
            )
            assertEquals(RelayDialResult.Offline, result)
            assertEquals(listOf(RelayAttempt.REFUSED_NODE_TOKEN), seen.toList())
            assertTrue(sent.single().contains("kr2.") && !sent.single().contains("kr1."))
        }
    }

    private class JoiningSocket(private val afterMs: Long) : RelaySocket {
        override suspend fun open() = Unit
        override fun send(message: RelaySocketMessage) = Unit
        override suspend fun receive(): RelaySocketMessage {
            delay(afterMs)
            return RelaySocketMessage.Text("""{"type":"joined"}""")
        }
        override suspend fun drained(below: Int) = Unit
        override fun close() = Unit
    }

    private class RefusingSocket(private val code: Int, private val sent: MutableList<String>) : RelaySocket {
        override suspend fun open() = Unit
        override fun send(message: RelaySocketMessage) {
            if (message is RelaySocketMessage.Text) sent.add(message.text)
        }
        override suspend fun receive(): RelaySocketMessage = throw RelaySocketClosedException(code)
        override suspend fun drained(below: Int) = Unit
        override fun close() = Unit
    }

    private companion object {
        const val HOST = "host-1"
    }
}
