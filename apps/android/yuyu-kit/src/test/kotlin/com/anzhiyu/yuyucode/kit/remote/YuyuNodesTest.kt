package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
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
import java.net.InetAddress
import java.net.ServerSocket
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
        @Volatile var exchangeAvailable = true
        val grants = AtomicReference(nodeTokens(nodes))
        val requests = CopyOnWriteArrayList<Pair<String, Map<String, String>>>()
        val clock = AtomicLong(1_797_500_100_000L)
        private val onClock = AtomicReference<(() -> Unit)?>()
        private val initialTickRead = CompletableDeferred<Unit>()
        val service = RelayRegionService(
            main = main,
            keys = keys,
            accessToken = { "access" },
            exchangeRelayToken = {
                if (!exchangeAvailable) awaitCancellation()
                RelayToken(
                    token = "kr1.${exchanges.incrementAndGet()}",
                    expiresAtMs = clock.get() + 3_600_000L,
                    nodeTokens = grants.get(),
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
    fun `a pending dial checks the current grant pin and sponsor switch before opening`() = withCloud { cloud ->
        val service = cloud.service
        service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
        service.hostSponsors(HOST, sponsorsMessage)
        val node = cloud.endpoints().first { it.isSponsor }
        service.setForeground(false)
        cloud.clock.addAndGet(7_200_000L)
        val pending = service.rankedEndpoints(
            HOST, HostRelay(id = "a".repeat(26), urls = listOf(main)), includeOfficial = true, awaitingToken = true,
        ).first { it.origin == node.origin }
        assertTrue(pending.isSponsor)
        assertNull(pending.token)
        assertNull(service.authorizedForDial(pending))
        service.token()
        assertEquals(node.token, service.authorizedForDial(pending)?.token)
        val sent = mutableListOf<String>()
        var enabled = true
        val access = RemoteChannel.RelayAccess(
            main = main,
            regions = service,
            token = { "account" },
            allowed = { enabled },
            open = { _, _ -> RefusingSocket(4404, sent) },
        )
        suspend fun tryNode(endpoint: RelayEndpoint, duringLookup: suspend () -> Unit = {}) {
            access.copy(token = { duringLookup(); "account" }).dial(
                id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                plan = { listOf(endpoint) to RelayRoutingMode.AUTO },
            )
        }
        tryNode(node.copy(token = "expired"))
        assertEquals(listOf(Relay.connectMessage(node.token)), sent)
        sent.clear()
        tryNode(node.copy(pin = "different"))
        tryNode(node) { service.setOfficialOnly(true) }
        tryNode(RelayEndpoint(main)) { enabled = false }
        assertTrue(sent.isEmpty())
    }

    @Test
    fun `an owner relay denying the upgrade still answered without an account credential`() = runBlocking {
        val own = RelayEndpoint("https://own.example.com", sendsToken = false)
        for (status in listOf(401, 403)) {
            val attempted = mutableListOf<RelayAttempt>()
            val sent = mutableListOf<String>()
            var lookups = 0
            val outcome = RemoteChannel.RelayAccess(
                main = main, allowed = { false }, isSignedIn = { false },
                token = { lookups++; "access" },
                open = { _, _ ->
                    object : RelaySocket by RefusingSocket(4401, sent) {
                        override suspend fun open() {
                            throw RelaySocketClosedException(null, httpStatus = status)
                        }
                    }
                },
            ).dial(
                id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                plan = { listOf(own) to RelayRoutingMode.AUTO },
                attempted = { _, attempt, _ -> attempted.add(attempt) },
            )
            assertEquals(RelayDialResult.Unreachable, outcome.result)
            assertEquals(listOf(RelayAttempt.ANSWERED), attempted)
            assertTrue(sent.isEmpty())
            assertEquals(0, lookups)
        }
    }

    @Test
    fun `an HTTP rejection of the upgrade cannot reject an unsent relay credential`() = withCloud { cloud ->
        val service = cloud.service
        service.setForeground(false)
        service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
        val node = cloud.endpoints().first { Relay.nodeOfToken(it.token.orEmpty()) == "jp-1" }
        val original = service.token()
        val refused = mutableListOf<String>()
        val sent = mutableListOf<String>()
        for (endpoint in listOf(RelayEndpoint(main), node)) {
            for (status in listOf(401, 403)) {
                val attempts = mutableListOf<RelayAttempt>()
                val result = RemoteChannel.RelayAccess(
                    main = main, regions = service,
                    token = { previous ->
                        if (previous != null) refused.add(previous)
                        service.token(previous)
                    },
                    open = { _, _ ->
                        object : RelaySocket by RefusingSocket(4401, sent) {
                            override suspend fun open() {
                                throw RelaySocketClosedException(null, httpStatus = status)
                            }
                        }
                    },
                ).dial(
                    id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                    plan = { listOf(endpoint) to RelayRoutingMode.AUTO },
                    attempted = { _, attempt, _ -> attempts.add(attempt) },
                )
                assertEquals(RelayDialResult.Unreachable, result.result)
                assertEquals(listOf(RelayAttempt.UNREACHABLE), attempts)
                assertTrue(sent.isEmpty())
                assertTrue(refused.isEmpty())
                assertEquals(original, service.token())
                assertEquals(node.token, service.authorizedForDial(node)?.token)
            }
        }
    }

    @Test
    fun `an old socket refusal cannot restart renewal or reject the same value after reactivation`() = withCloud { cloud ->
        val service = cloud.service
        service.setForeground(false)
        val original = checkNotNull(service.token())
        val lookups = mutableListOf<String?>()
        val sent = mutableListOf<String>()
        var reissued: String? = null
        val outcome = RemoteChannel.RelayAccess(
            main = main, regions = service,
            token = { prior -> lookups.add(prior); service.token(prior) },
            open = { _, _ ->
                object : RelaySocket by RefusingSocket(4401, sent) {
                    override suspend fun receive(): RelaySocketMessage {
                        service.setActive(false)
                        cloud.exchanges.set(0)
                        service.setActive(true)
                        reissued = service.token()
                        throw RelaySocketClosedException(4401)
                    }
                }
            },
        ).dial(
            id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
            plan = { listOf(RelayEndpoint(main)) to RelayRoutingMode.AUTO },
        )
        assertEquals(listOf(Relay.connectMessage(original)), sent)
        assertEquals(original, reissued)
        assertEquals(RelayDialResult.Unreachable, outcome.result)
        assertEquals(original, service.token())
        assertEquals(listOf<String?>(null), lookups)
    }

    @Test
    fun `a second refusal and a refusal before an own win both retire the main credential`() {
        for (ownWins in listOf(false, true)) withCloud { cloud ->
            val service = cloud.service
            service.setForeground(false)
            val sent = mutableListOf<String>()
            val endpoints = buildList {
                add(RelayEndpoint(main))
                if (ownWins) add(RelayEndpoint("https://own.example.com", sendsToken = false))
            }
            val outcome = RemoteChannel.RelayAccess(
                main = main, regions = service, token = { service.token(it) },
                open = { url, _ ->
                    if ("own.example.com" in url) JoiningSocket(0) else RefusingSocket(if (ownWins) 4401 else 4403, sent)
                },
            ).dial(
                id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                plan = { endpoints to RelayRoutingMode.AUTO },
            )
            if (ownWins) (outcome.result as RelayDialResult.Joined).socket.close()
            assertEquals(if (ownWins) 1 else 2, sent.size)
            assertFalse(Relay.connectMessage(service.token()) in sent)
        }
    }

    @Test
    fun `the main relay receives the renewed credential when it changes during open`() {
        for (refuseFirst in listOf(false, true)) withCloud { cloud ->
            val service = cloud.service
            service.setForeground(false)
            val original = checkNotNull(service.token())
            val sent = mutableListOf<String>()
            val refused = mutableListOf<String>()
            var renewed: String? = null
            val outcome = RemoteChannel.RelayAccess(
                main = main, regions = service, token = { prior ->
                    if (prior != null) refused.add(prior)
                    service.token(prior)
                },
                open = { _, _ ->
                    object : RelaySocket by JoiningSocket(0) {
                        override suspend fun open() {
                            if (sent.isNotEmpty()) return
                            cloud.clock.addAndGet(3_100_000L)
                            while (service.token() == original) delay(5)
                            renewed = checkNotNull(service.token())
                        }

                        override fun send(message: RelaySocketMessage) {
                            sent.add((message as RelaySocketMessage.Text).text)
                        }

                        override suspend fun receive(): RelaySocketMessage {
                            if (refuseFirst && sent.size == 1) throw RelaySocketClosedException(4401)
                            return RelaySocketMessage.Text("""{"type":"joined"}""")
                        }
                    }
                },
            ).dial(
                id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                plan = { listOf(RelayEndpoint(main)) to RelayRoutingMode.AUTO },
            )
            assertTrue(outcome.result is RelayDialResult.Joined)
            (outcome.result as RelayDialResult.Joined).socket.close()
            val first = checkNotNull(renewed)
            assertTrue(first != original)
            assertEquals(if (refuseFirst) listOf(first) else emptyList(), refused)
            val expected = if (refuseFirst) listOf(first, checkNotNull(service.token())) else listOf(first)
            assertEquals(expected.map { Relay.connectMessage(it) }, sent)
        }
    }

    @Test
    fun `a main credential replaced while the socket opens is never sent`() = withCloud { cloud ->
        val service = cloud.service
        service.setForeground(false)
        val original = checkNotNull(service.token())
        val sent = mutableListOf<String>()
        val outcome = RemoteChannel.RelayAccess(
            main = main, regions = service, token = { service.token(it) },
            open = { _, _ ->
                object : RelaySocket by RefusingSocket(4404, sent) {
                    override suspend fun open() { service.token(original) }
                }
            },
        ).dial(
            id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
            plan = { listOf(RelayEndpoint(main)) to RelayRoutingMode.AUTO },
        )
        assertTrue(outcome.result is RelayDialResult.Unreachable)
        assertTrue(sent.isEmpty())
    }

    @Test
    fun `a phone one hour fast can send a newly issued legacy token to main once`() = runBlocking {
        val server = 1_797_500_100_000L
        val hour = 3_600_000L
        val now = AtomicLong(server + hour)
        val exchanges = AtomicInteger()
        val account = AccountService(
            baseUrl = "https://account.example", nowMs = now::get,
            fetcher = AccountHttpFetcher {
                if (exchanges.incrementAndGet() > 1) throw java.io.IOException()
                now.addAndGet(50L)
                val reply = """{"token":"kr1.fresh","expiresAt":${server + hour}}"""
                AccountHttpResponse(200, reply.toByteArray())
            },
        )
        val service = RelayRegionService(
            main = main, nowMs = now::get, accessToken = { "access" },
            exchangeRelayToken = { account.relayToken("access") },
            fetcher = AccountHttpFetcher {
                AccountHttpResponse(200, """{"relay":"kettu","features":["relay-tokens"]}""".toByteArray())
            },
        )
        try {
            service.setActive(true)
            val sent = mutableListOf<String>()
            val access = RemoteChannel.RelayAccess(
                main = main, regions = service, token = service::token,
                open = { _, _ -> RefusingSocket(4404, sent) },
            )
            suspend fun dial() = access.dial(
                id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                plan = { listOf(RelayEndpoint(main)) to RelayRoutingMode.AUTO },
            )
            dial()
            assertEquals(listOf(Relay.connectMessage("kr1.fresh")), sent)
            assertEquals(1, exchanges.get())
            assertEquals("access", service.mainRelayFallback())
            dial()
            assertEquals(2, exchanges.get())
            assertEquals(listOf(Relay.connectMessage("kr1.fresh"), Relay.connectMessage("access")), sent)
        } finally {
            service.close()
        }
    }

    @Test
    fun `a fast phone lists computers with the freshly issued legacy grant only for this request`() = runBlocking {
        for (change in listOf("expired", "expiresDuringOpen", "signOut", "refused")) {
            val blocked = change == "signOut" || change == "refused"
            ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
                server.soTimeout = 4_000
                val peer = async(Dispatchers.IO) {
                    server.accept().use { socket ->
                        socket.soTimeout = 4_000
                        val input = socket.getInputStream().bufferedReader()
                        val headers = generateSequence { input.readLine() }.takeWhile { it.isNotEmpty() }.toList()
                        if (headers.isNotEmpty()) {
                            val key = ByteArray(32) { it.toByte() }
                            val body = """{"hosts":[{"id":"${Relay.hostId(key)}","key":"${Base64Url.encode(key)}","name":"Desk","platform":"darwin"}]}"""
                            socket.getOutputStream().write(
                                ("HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n" + body).toByteArray(),
                            )
                        }
                        headers
                    }
                }
                val origin = "http://127.0.0.1:${server.localPort}"
                val session = AtomicLong(1L)
                val expires = 1_797_500_100_000L + 3_600_000L
                val clock = AtomicLong(if (change == "expiresDuringOpen") expires - 50L else expires + 50L)
                val service = RelayRegionService(
                    main = origin, nowMs = clock::get, accountSession = session::get,
                    accessToken = { "access" }, exchangeRelayToken = { RelayToken("kr1.fresh", expires) },
                    fetcher = AccountHttpFetcher {
                        AccountHttpResponse(200, """{"relay":"kettu","features":["relay-tokens"]}""".toByteArray())
                    },
                )
                try {
                    service.setActive(true)
                    val endpoints = listOf(RelayEndpoint(origin))
                    val result = Discovery.withAccountHostsToken(service) { token ->
                        val first = Discovery.accountHosts(
                            endpoints = endpoints, token = token,
                            signedIn = true, pairedPublicKeys = emptySet(), regions = service,
                            current = {
                                // Change conditions between preparing the request and writing headers.
                                clock.set(expires + 50L)
                                if (change == "signOut") session.incrementAndGet()
                                if (change == "refused") runBlocking { service.refusedMainToken("kr1.fresh") }
                                true
                            },
                        )
                        if (!blocked) {
                            val repeated = Discovery.accountHosts(
                                endpoints = endpoints, token = token,
                                signedIn = true, pairedPublicKeys = emptySet(), regions = service,
                            ) { _, _, _ -> 200 to """{"hosts":[]}""".toByteArray() }
                            assertEquals(AccountHosts.Unavailable, repeated)
                        }
                        first
                    }
                    val headers = peer.await()
                    if (blocked) {
                        assertTrue(headers.isEmpty())
                        assertEquals(AccountHosts.Unavailable, result)
                    } else {
                        assertEquals("GET /v1/hosts HTTP/1.1", headers.first())
                        assertEquals(listOf("Authorization: Bearer kr1.fresh"), headers.filter { it.startsWith("Authorization:", true) })
                        assertEquals("Desk", (result as AccountHosts.Listed).hosts.single().name)
                        assertNull(service.mainTokenForSend("kr1.fresh"))
                        assertEquals("access", service.mainRelayFallback())
                    }
                } finally {
                    service.close()
                }
            }
        }
    }

    @Test
    fun `a fresh legacy reply still needs the same login and permission when the socket opens`() = runBlocking {
        for (change in listOf("login", "disable", "refusal")) {
            val now = 1_797_503_700_050L
            val login = AtomicLong(1)
            val sent = mutableListOf<String>()
            val service = RelayRegionService(
                main = main, nowMs = { now }, accountSession = login::get, accessToken = { "access" },
                exchangeRelayToken = { RelayToken("kr1.fresh", now - 50) },
                fetcher = AccountHttpFetcher { throw java.io.IOException() },
            )
            try {
                service.setActive(true)
                var opened = false
                RemoteChannel.RelayAccess(
                    main = main, regions = service, token = service::token,
                    open = { _, _ ->
                        object : RelaySocket by RefusingSocket(4404, sent) {
                            override suspend fun open() {
                                opened = true
                                when (change) {
                                    "login" -> login.incrementAndGet()
                                    "disable" -> service.setActive(false)
                                    "refusal" -> service.refusedMainToken("kr1.fresh")
                                }
                            }
                        }
                    },
                ).dial(
                    id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                    plan = { listOf(RelayEndpoint(main)) to RelayRoutingMode.AUTO },
                )
                assertTrue(opened, change)
                assertTrue(sent.isEmpty(), change)
            } finally {
                service.close()
            }
        }
    }

    @Test
    fun `a legacy dial waits for failed renewal and keeps its selected token across open only for legacy servers`() = runBlocking {
        for (legacy in listOf(true, false)) {
            val now = AtomicLong(1_797_500_100_000L)
            val expiry = now.get() + 3_600_000L
            val deadline = if (legacy) expiry else expiry + 3_600_000L
            val order = CopyOnWriteArrayList<String>()
            val token = RelayToken("kr1.original", expiry, validUntilMs = deadline.takeUnless { legacy })
            val service = RelayRegionService(
                main = main, nowMs = now::get, accessToken = { "access" },
                exchangeRelayToken = {
                    if (now.get() < expiry - 1) token else {
                        delay(25)
                        order.add("failed")
                        throw java.io.IOException()
                    }
                },
                fetcher = AccountHttpFetcher {
                    AccountHttpResponse(200, """{"relay":"kettu","features":["relay-tokens"]}""".toByteArray())
                },
            )
            try {
                service.setActive(true)
                assertEquals(token.token, service.token())
                now.set(deadline - 1)
                val sent = mutableListOf<String>()
                RemoteChannel.RelayAccess(
                    main = main, regions = service, token = { service.token(it) },
                    open = { _, _ ->
                        object : RelaySocket by RefusingSocket(4404, sent) {
                            override suspend fun open() {
                                order.add("open")
                                now.set(deadline)
                            }
                        }
                    },
                ).dial(
                    id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                    plan = { listOf(RelayEndpoint(main)) to RelayRoutingMode.AUTO },
                )
                if (legacy) {
                    assertEquals(listOf("failed", "open"), order)
                    assertEquals(listOf(Relay.connectMessage(token.token)), sent)
                } else {
                    assertTrue("open" in order)
                    assertTrue(sent.isEmpty())
                }
            } finally {
                service.close()
            }
        }
    }

    @Test
    fun `a refused main grant still retries main with access while independent nodes survive`() = runBlocking {
        val now = 1_797_500_100_000L
        val deadline = now + 3_600_000L
        val node = RelayToken.NodeToken(nodeToken("jp-1"), deadline, validUntilMs = deadline)
        val sent = mutableListOf<String>()
        val calls = AtomicInteger()
        val service = RelayRegionService(
            main = main, nowMs = { now }, accessToken = { "access" },
            exchangeRelayToken = {
                if (calls.incrementAndGet() > 1) awaitCancellation()
                RelayToken("kr1.first", deadline, validUntilMs = deadline, nodeTokens = mapOf("jp-1" to node))
            },
            fetcher = AccountHttpFetcher { throw java.io.IOException() },
        )
        try {
            service.setActive(true)
            val outcome = RemoteChannel.RelayAccess(
                main = main, regions = service, token = service::token,
                open = { _, _ -> RefusingSocket(if (sent.isEmpty()) 4401 else 4404, sent) },
            ).dial(
                id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                plan = { listOf(RelayEndpoint(main)) to RelayRoutingMode.AUTO },
            )
            assertEquals(RelayDialResult.Offline, outcome.result)
            assertEquals(listOf("kr1.first", "access").map { Relay.connectMessage(it) }, sent)
        } finally {
            service.close()
        }
    }

    @Test
    fun `an unreachable independent node falls back to the main access token without waiting for renewal`() {
        for (mode in listOf(RelayRoutingMode.AUTO, RelayRoutingMode.PRIORITY)) withCloud { cloud ->
            val service = cloud.service
            service.setForeground(false)
            service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
            val expiry = cloud.clock.get() + 3_600_000L
            val grant = RelayToken.NodeToken(nodeToken("jp-1"), expiry, validUntilMs = expiry + 3_600_000L)
            cloud.grants.set(cloud.grants.get() + ("jp-1" to grant))
            service.token(service.token())
            val node = cloud.endpoints().first { Relay.nodeOfToken(it.token.orEmpty()) == "jp-1" }
            cloud.exchangeAvailable = false
            cloud.clock.set(expiry)
            val attempted = mutableListOf<String>()
            val sent = mutableListOf<String>()
            val outcome = RemoteChannel.RelayAccess(
                main = main, regions = service, token = { service.token(it) },
                open = { url, _ ->
                    if (url.startsWith("wss" + node.origin.removePrefix("https"))) {
                        object : RelaySocket by RefusingSocket(4404, sent) {
                            override suspend fun receive(): RelaySocketMessage =
                                throw RelaySocketClosedException(null, cause = java.io.IOException())
                            override fun send(message: RelaySocketMessage) {
                                sent.add((message as RelaySocketMessage.Text).text)
                            }
                        }
                    } else {
                        object : RelaySocket by JoiningSocket(0) {
                            override fun send(message: RelaySocketMessage) {
                                sent.add((message as RelaySocketMessage.Text).text)
                            }
                        }
                    }
                },
            ).dial(
                id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 250,
                plan = { listOf(RelayEndpoint(main, tier = 0), node.copy(tier = 1)) to mode },
                attempted = { origin, _, _ -> attempted.add(origin) },
            )
            val joined = outcome.result as RelayDialResult.Joined
            joined.socket.close()
            assertEquals(main, joined.relay)
            assertFalse(outcome.tokenTimedOut)
            assertEquals(listOf(node.origin, main), attempted)
            assertEquals(listOf(Relay.connectMessage(node.token), Relay.connectMessage("access")), sent)
        }
    }

    @Test
    fun `two silent independent nodes leave the main fallback time in the same dial`() {
        for (mode in listOf(RelayRoutingMode.AUTO, RelayRoutingMode.PRIORITY)) withCloud { cloud ->
            val service = cloud.service
            service.setForeground(false)
            service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
            service.hostSponsors(HOST, sponsorsMessage)
            val expiry = cloud.clock.get() + 3_600_000L
            cloud.grants.set(cloud.grants.get().mapValues { entry ->
                entry.value.copy(expiresAtMs = expiry, validUntilMs = expiry + 3_600_000L)
            })
            service.token(service.token())
            val endpoints = cloud.endpoints()
            val first = endpoints.first { Relay.nodeOfToken(it.token.orEmpty()) == "jp-1" }
            val second = endpoints.first { it.isSponsor }
            cloud.exchangeAvailable = false
            cloud.clock.set(expiry)
            val id = "a".repeat(26)
            val mainUrl = Relay.socketUrl(main, Relay.connectPath(id))
            val sent = mutableListOf<String>()
            val outcome = RemoteChannel.RelayAccess(
                main = main, regions = service, token = { service.token(it) },
                open = { url, _ ->
                    object : RelaySocket by RefusingSocket(4404, sent) {
                        override suspend fun receive(): RelaySocketMessage {
                            if (url != mainUrl) awaitCancellation()
                            return RelaySocketMessage.Text("""{"type":"joined"}""")
                        }
                    }
                },
            ).dial(
                id = id, timeoutMs = 900, tokenTimeoutMs = 250,
                autoStaggerMs = 2_000, tierStaggerMs = 2_000,
                plan = { listOf(RelayEndpoint(main, tier = 0), first.copy(tier = 1), second.copy(tier = 2)) to mode },
            )
            val joined = outcome.result as RelayDialResult.Joined
            joined.socket.close()
            assertEquals(main, joined.relay)
            assertEquals(listOf(first.token, second.token, "access").map { Relay.connectMessage(it) }, sent)
        }
    }

    @Test
    fun `a listed node can join and list hosts with only its own credential`() = withCloud { cloud ->
        val service = cloud.service
        service.setForeground(false)
        service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
        val expiry = cloud.clock.get() + 3_600_000L
        val grant = RelayToken.NodeToken(nodeToken("jp-1"), expiry, validUntilMs = expiry + 3_600_000L)
        cloud.grants.set(cloud.grants.get() + ("jp-1" to grant))
        service.token(service.token())
        val node = cloud.endpoints().first { Relay.nodeOfToken(it.token.orEmpty()) == "jp-1" }
        cloud.exchangeAvailable = false
        cloud.clock.set(expiry)
        val endpoints = listOf(RelayEndpoint(main), node)
        val sent = mutableListOf<String>()
        val outcome = RemoteChannel.RelayAccess(
            main = main, regions = service, staggerMs = 0, token = { service.token(it) },
            open = { _, _ ->
                object : RelaySocket by JoiningSocket(0) {
                    override fun send(message: RelaySocketMessage) { sent.add((message as RelaySocketMessage.Text).text) }
                }
            },
        ).dial(
            id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
            plan = { endpoints to RelayRoutingMode.AUTO },
        )
        assertTrue(outcome.result is RelayDialResult.Joined)
        (outcome.result as RelayDialResult.Joined).socket.close()
        assertFalse(outcome.tokenTimedOut)
        assertEquals(listOf(Relay.connectMessage(node.token)), sent)
        val queried = mutableListOf<String>()
        val discovered = Discovery.accountHosts(
            endpoints = endpoints, token = null, pairedPublicKeys = emptySet(), signedIn = true, regions = service,
        ) { endpoint, _, token ->
            queried.add(endpoint.origin)
            assertTrue(token == node.token)
            200 to """{"hosts":[]}""".toByteArray()
        }
        assertTrue(discovered is AccountHosts.Listed)
        assertEquals(listOf(node.origin), queried)
        val refused = Discovery.accountHosts(
            endpoints = endpoints, token = null, pairedPublicKeys = emptySet(), signedIn = true, regions = service,
        ) { _, _, _ -> 401 to byteArrayOf() }
        assertEquals(AccountHosts.Unavailable, refused)
        assertNull(service.authorizedForDial(node))
    }

    @Test
    fun `a node credential cannot be offered to the main relay by a stale discovery plan`() = withCloud { cloud ->
        val service = cloud.service
        val sent = mutableListOf<String>()
        val result = Discovery.accountHosts(
            endpoints = listOf(RelayEndpoint(main, token = nodeToken("jp-1"))),
            token = service.token(), pairedPublicKeys = emptySet(), signedIn = true, regions = service,
        ) { _, _, token ->
            sent.add(token)
            200 to """{"hosts":[]}""".toByteArray()
        }
        assertEquals(AccountHosts.Unavailable, result)
        assertTrue(sent.isEmpty())
    }

    @Test
    fun `a superseded discovery still reports the refused node unless the login changed`() {
        for (changedLogin in listOf(false, true)) withCloud { cloud ->
            val service = cloud.service
            service.setForeground(false)
            service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
            val node = cloud.endpoints().first { Relay.nodeOfToken(it.token.orEmpty()) == "jp-1" }
            var current = true
            val answer = Discovery.accountHosts(
                endpoints = listOf(node), token = service.token(), pairedPublicKeys = emptySet(), signedIn = true,
                regions = service, current = { current },
            ) { _, _, sent ->
                assertEquals(node.token, sent)
                if (changedLogin) {
                    service.setActive(false)
                    service.setActive(true)
                    service.token()
                }
                current = false
                cloud.exchangeAvailable = false
                403 to byteArrayOf()
            }
            assertEquals(AccountHosts.Unavailable, answer)
            assertEquals(if (changedLogin) node.token else null, service.authorizedForDial(node)?.token)
        }
    }

    @Test
    fun `a node renewal during open or before joined keeps the authorized socket`() {
        for (duringOpen in listOf(true, false)) withCloud { cloud ->
            val service = cloud.service
            service.setForeground(false)
            service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
            val node = cloud.endpoints().first { Relay.nodeOfToken(it.token.orEmpty()) == "jp-1" }
            val previous = cloud.grants.get().getValue("jp-1")
            val fresh = previous.copy(token = previous.token + "new")
            suspend fun renew() {
                cloud.grants.set(cloud.grants.get() + ("jp-1" to fresh))
                cloud.clock.addAndGet(3_100_000L)
                service.token()
                while (service.authorizedForDial(node)?.token != fresh.token) delay(5)
            }
            val sent = mutableListOf<String>()
            var closed = false
            val outcome = RemoteChannel.RelayAccess(
                main = main, regions = service, token = { service.token(it) },
                open = { _, _ ->
                    object : RelaySocket by JoiningSocket(0) {
                        override suspend fun open() {
                            if (duringOpen) renew()
                        }
                        override fun send(message: RelaySocketMessage) {
                            sent.add((message as RelaySocketMessage.Text).text)
                        }
                        override suspend fun receive(): RelaySocketMessage {
                            if (!duringOpen) renew()
                            return RelaySocketMessage.Text("""{"type":"joined"}""")
                        }
                        override fun close() { closed = true }
                    }
                },
            ).dial(
                id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                plan = { listOf(node) to RelayRoutingMode.AUTO },
            )
            assertEquals(listOf(Relay.connectMessage(if (duringOpen) fresh.token else previous.token)), sent)
            assertFalse(closed)
            val joined = outcome.result as RelayDialResult.Joined
            assertEquals(node.origin, joined.relay)
            joined.socket.close()
        }
    }

    @Test
    fun `opening rechecks the grant and a late rejection cannot clear its replacement`() = withCloud { cloud ->
        val service = cloud.service
        service.setForeground(false)
        service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
        val node = cloud.endpoints().first { Relay.nodeOfToken(it.token.orEmpty()) == "jp-1" }
        val original = cloud.grants.get().getValue("jp-1")
        suspend fun rotate(suffix: String) {
            val replacement = original.copy(token = original.token + suffix)
            cloud.grants.set(cloud.grants.get() + ("jp-1" to replacement))
            service.token(service.token())
        }
        var sentCurrent = false
        val attempts = mutableListOf<RelayAttempt>()
        val access = RemoteChannel.RelayAccess(
            main = main, regions = service, token = { service.token(it) },
            open = { _, _ ->
                object : RelaySocket by JoiningSocket(0) {
                    override suspend fun open() = rotate("b")
                    override fun send(message: RelaySocketMessage) {
                        sentCurrent = (message as RelaySocketMessage.Text).text == Relay.connectMessage(original.token + "b")
                    }
                    override suspend fun receive(): RelaySocketMessage {
                        rotate("c")
                        throw RelaySocketClosedException(4401)
                    }
                }
            },
        )
        val result = access.dial(
            id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
            plan = { listOf(node) to RelayRoutingMode.AUTO },
            attempted = { _, attempt, _ -> attempts.add(attempt) },
        )
        assertEquals(RelayDialResult.Offline, result.result)
        assertTrue(sentCurrent)
        assertEquals(RelayAttempt.REFUSED_NODE_TOKEN, attempts.single())
        // The channel may deliver its statistics after a different exchange has finished.
        service.dialed(node.origin, attempts.single(), official = true)
        assertTrue(service.authorizedForDial(node)?.token == original.token + "c")

        cloud.grants.set(emptyMap())
        val refusal = access.copy(open = { _, _ ->
            object : RelaySocket by JoiningSocket(0) {
                override suspend fun receive(): RelaySocketMessage = throw RelaySocketClosedException(4403)
            }
        })
        refusal.dial(
            id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
            plan = { listOf(node) to RelayRoutingMode.AUTO },
        )
        assertTrue(service.authorizedForDial(node) == null)
    }

    @Test
    fun `a grant expiring during open or join leaves the own candidate in the race`() {
        for (expiry in listOf("open", "join", "queued")) withCloud { cloud ->
            val service = cloud.service
            service.setForeground(false)
            service.hostRegions(HOST, message("relay.regions", response, listOf("main", "jp-1")))
            val node = cloud.endpoints().first { Relay.nodeOfToken(it.token.orEmpty()) == "jp-1" }
            val own = RelayEndpoint("https://own.example.com", sendsToken = false)
            val grant = cloud.grants.get().getValue("jp-1").copy(expiresAtMs = cloud.clock.get() + 1)
            cloud.grants.set(cloud.grants.get() + ("jp-1" to grant))
            service.token(service.token())
            var sent = false
            var closed = false
            var plans = 0
            val access = RemoteChannel.RelayAccess(
                main = main, regions = service, token = { service.token(it) }, staggerMs = 5_000,
                open = { url, _ ->
                    if ("own.example.com" in url) JoiningSocket(0) else object : RelaySocket by JoiningSocket(0) {
                        override suspend fun open() {
                            if (expiry == "open") cloud.clock.incrementAndGet()
                        }
                        override fun send(message: RelaySocketMessage) { sent = true }
                        override suspend fun receive(): RelaySocketMessage {
                            if (expiry == "join") cloud.clock.incrementAndGet()
                            return RelaySocketMessage.Text("""{"type":"joined"}""")
                        }
                        override fun close() { closed = true }
                    }
                },
            )
            val outcome = access.dial(
                id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                plan = { plans++; listOf(node, own) to RelayRoutingMode.AUTO },
                attempted = { origin, result, _ ->
                    if (expiry == "queued" && origin == node.origin && result == RelayAttempt.JOINED) {
                        cloud.clock.incrementAndGet()
                    }
                },
            )
            val joined = outcome.result as RelayDialResult.Joined
            joined.socket.close()
            assertEquals(own.origin, joined.relay)
            assertEquals(expiry != "open", sent)
            assertTrue(closed)
            assertEquals(1, plans)
        }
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
    fun `only a boolean Pro flag spares premium sponsors the 30 ms, and unknown pools are ordinary`() {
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
                val rtts = mapOf(fixture.id to 90, fixture.secondId to 80, "main" to 100)
                return RelayRegions.rank(legs, { rtts[it.id] }).map { it.id }
            }
            val free = listOf("main", fixture.secondId, fixture.id)
            assertEquals(free, ranked(null))
            assertEquals(free, ranked(false))
            assertEquals(free, ranked("true"))
            assertEquals(listOf(fixture.id, "main", fixture.secondId), ranked(true))
        } finally {
            fixture.service.close()
        }
    }

    /** The host says that the main relay and both sponsor nodes are 10 ms from it. */
    internal suspend fun tellDistances(catalog: RdTestCatalog, hostId: String) {
        catalog.service.hostRegions(hostId, message("relay.regions", catalog.response(), listOf("main")))
        val ids = listOf(catalog.id, catalog.secondId)
        catalog.service.hostSponsors(hostId, message("relay.sponsors", catalog.sponsors().toJson(), ids))
    }

    /** The main relay 100 ms away and two sponsor nodes, a premium one 50 ms and an ordinary one [ordinaryMs]. */
    internal fun withProNodes(
        pro: Boolean = true,
        ordinaryMs: Int = 30,
        sameList: Boolean = false,
        test: suspend (RdTestCatalog, HostRelay) -> Unit,
    ) = runBlocking {
        val fixture = RdTestCatalog("reader").apply {
            official = JsonArray(listOf(jsonObj("id" to "main", "name" to "Main", "url" to main, "state" to "active")))
            secondLoad = 0
            marked = false
            firstRouting = jsonObj("pool" to "premium", "pro" to pro)
            secondRouting = jsonObj("pool" to "sponsor", "pro" to pro)
            val rtts = mapOf(ordinary to 50, secondOrdinary to ordinaryMs, main to 100)
            ping = { rtts[it] }
            if (sameList) {
                val signedAt = nowMs()
                issuedAt = { signedAt }
            }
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
            tellDistances(fixture, HOST)
            test(fixture, HostRelay(id = "a".repeat(26), urls = listOf(fixture.main)))
        } finally {
            service.close()
        }
    }

    @Test
    fun `nodes go by speed for Pro too, ordinary sponsors alone counting 30 ms slower`() {
        fun check(pro: Boolean, ordinaryMs: Int, vararg expected: String) = withProNodes(pro, ordinaryMs) { f, host ->
            val names = mapOf(f.ordinary to "premium", f.secondOrdinary to "ordinary", f.main to "main")
            // What each takes to the host, without the 30 ms.
            val rtts = mapOf("premium" to 60, "ordinary" to ordinaryMs + 10, "main" to 110)
            suspend fun order(relay: HostRelay): List<String?> {
                val ranked = f.service.rankedEndpoints(HOST, relay, includeOfficial = true)
                assertEquals(ranked.map { rtts[names[it.origin]] }, ranked.map { it.rttMs })
                return ranked.map { names[it.origin] }
            }
            assertEquals(expected.toList(), f.service.ranked(HOST)!!.map { names[it.origin] })
            assertEquals(expected.toList(), order(host))
            // The main relay goes last within a tier.
            val sponsors = expected.filter { it != "main" }
            val policy = RelayPolicy(mode = RelayRoutingMode.PRIORITY, order = listOf("community"))
            assertEquals(sponsors + "main", order(host.copy(policy = policy)))
            val asked = f.service.preferSponsorMessage().strList("regions")
            assertEquals(sponsors, asked.map { if (it == f.id) "premium" else "ordinary" })
        }
        for (pro in listOf(true, false)) {
            check(pro, 1, "ordinary", "premium", "main")
            check(pro, 80, "premium", "main", "ordinary")
        }
        // Without Pro both sponsor nodes are ordinary.
        check(true, 30, "premium", "ordinary", "main")
        check(false, 30, "ordinary", "premium", "main")
        check(true, 50, "premium", "ordinary", "main")
    }

    @Test
    fun `a host is told how far each sponsor node is, unless the user chose one`() = withProNodes(sameList = true) { f, _ ->
        val service = f.service
        suspend fun legs() = service.preferSponsorMessage().arr("rtts")?.associate { it.str("id") to (it as JsonObject)["rtt"] }
        fun rtts(first: Int?, second: Int?) = mapOf(f.id to JsonPrimitive(first), f.secondId to JsonPrimitive(second))
        assertEquals(rtts(50, 30), legs())

        // One that keeps failing is not to be used, though it answers. With none left to use instead, it is again.
        repeat(2) { service.failed(f.ordinary) }
        assertEquals(rtts(null, 30), legs())
        repeat(2) { service.failed(f.secondOrdinary) }
        assertEquals(rtts(50, 30), legs())
        service.clearTransientCooldowns()

        // The user's choice holds by its place in `regions`, as every host reads it.
        service.setPreference(RelayPreference.Official(f.secondId))
        assertEquals(f.secondId, service.preferSponsorMessage().strList("regions").first())
        assertFalse("rtts" in service.preferSponsorMessage()!!)
        service.setPreference(RelayPreference.Official("main"))
        assertEquals(rtts(50, 30), legs())

        f.ping = { if (it == f.ordinary) null else 30 }
        // A node that is being timed already is passed over, so ask until the new time is in.
        withTimeoutOrNull(5_000L) { while (legs() != rtts(null, 30)) { service.measureAll(); delay(10L) } }
        assertEquals(rtts(null, 30), legs())
    }

    @Test
    fun `the leg to a node never timed is left out`() {
        val regions = listOf("s-0", "s-1", "s-2").map { node(it, ProSponsorPool.SPONSOR, pro = false) }
        val legs = RelayRegions.legs(
            list = RegionList(serial = 1, regions = regions),
            isTimed = { it.id != "s-1" },
            deviceRtt = { if (it.id == "s-0") 20 else null },
            isCoolingDown = { false },
        )
        assertEquals(listOf("s-0" to 20, "s-2" to null), legs)
    }

    /** An official node without a pool, else a sponsor's, whose pool only a Pro view tells. */
    private fun node(id: String, pool: ProSponsorPool?, pro: Boolean) = ListedRegion(
        id = id, name = id, origin = "https://$id.example.com", isSponsor = pool != null, proPool = pool.takeIf { pro },
    )

    @Test
    fun `a host is asked for the fastest nodes, with 30 ms more for ordinary ones`() {
        fun fastest(pro: Boolean, premium: Int): List<String> {
            val rtts = mapOf("s-0" to 1, "s-1" to premium, "s-2" to 5)
            val regions = rtts.keys.map { id ->
                node(id, if (id == "s-1") ProSponsorPool.PREMIUM else ProSponsorPool.SPONSOR, pro)
            }
            return RelayRegions.fastest(RegionList(serial = 1, regions = regions), { rtts[it.id] })
        }
        assertEquals(listOf("s-1", "s-0"), fastest(pro = true, premium = 20))
        assertEquals(listOf("s-0", "s-2"), fastest(pro = false, premium = 20))
        for (pro in listOf(true, false)) assertEquals(listOf("s-0", "s-2"), fastest(pro, premium = 150))
    }

    @Test
    fun `Pro gets no node over 30 ms slower than Free, whatever the speeds`() {
        class Node(val pool: ProSponsorPool?, val device: Int, val host: Int)
        var seed = 920L
        fun random(below: Int): Int {
            seed = seed * 48_271 % 2_147_483_647
            return (seed % below).toInt()
        }
        val pools = listOf(null, ProSponsorPool.PREMIUM, ProSponsorPool.SPONSOR)
        repeat(500) { round ->
            val nodes = List(2 + random(7)) { "n-$it" to Node(pools[random(3)], random(250), random(250)) }.toMap()
            // How far the nodes are that the device tries, and those it asks its host for.
            fun chosen(pro: Boolean): List<List<Int>> {
                val regions = nodes.map { (id, node) -> node(id, node.pool, pro) }
                val legs = regions.map { HostLegRegion(it, hostRtt = nodes.getValue(it.id).host) }
                return listOf(
                    RelayRegions.rank(legs, { nodes.getValue(it.id).device })
                        .map { nodes.getValue(it.id).run { device + host } },
                    RelayRegions.fastest(RegionList(serial = 1, regions = regions), { nodes.getValue(it.id).device })
                        .map { nodes.getValue(it).device },
                )
            }
            val free = chosen(pro = false)
            val slower = chosen(pro = true)
                .mapIndexed { i, all -> all.filterIndexed { n, ms -> ms - free[i][n] > 30 } }
            assertEquals(listOf(emptyList<Int>(), emptyList()), slower, "round $round")
        }
    }

    @Test
    fun `local Pro view spares premium the 30 ms across host preferences sessions and files`() = withProNodes { f, host ->
        val service = f.service
        val expected = listOf(f.ordinary, f.secondOrdinary, f.main)
        suspend fun sessions() = service.rankedEndpoints(HOST, host, includeOfficial = true).map { it.origin }
        assertEquals(expected, sessions())
        val priority = host.copy(policy = RelayPolicy(mode = RelayRoutingMode.PRIORITY, order = listOf("community")))
        assertEquals(expected, service.rankedEndpoints(HOST, priority, includeOfficial = true).map { it.origin })
        assertEquals(expected, service.ranked(HOST)!!.map { it.origin })
        val files = service.rankedDataLaneEndpoints(HOST, host, includeOfficial = true, policy = DataLaneRelayPolicy.ANY)
        assertEquals(expected, files.endpoints.map { it.origin })
        assertEquals(JsonPrimitive(f.id), service.preferSponsorMessage().arr("regions")!!.first())
        assertEquals(f.secondId, service.rdGrant()?.id)
        service.setPreference(RelayPreference.Official(f.secondId))
        assertEquals(f.secondOrdinary, sessions().first())
        service.setPreference(RelayPreference.Automatic)
        service.drained(f.ordinary)
        assertEquals(listOf(f.secondOrdinary, f.main, f.ordinary), sessions())
        // Nobody is to move to a node that goes out of service, however near it is.
        val left = service.rankedEndpoints(HOST, host, includeOfficial = true)
        assertEquals(listOf(40, 110, null), left.map { it.rttMs })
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
        val expected = listOf(f.secondOrdinary, f.ordinary, f.main)
        assertEquals(expected, f.service.ranked(HOST)!!.map { it.origin })
        assertEquals(expected, f.service.rankedEndpoints(HOST, host, includeOfficial = true).map { it.origin })
    }

    @Test
    fun `premium starts before ordinary sponsors when racing without an official node`() = withProNodes { f, host ->
        val relays = f.service.rankedEndpoints(HOST, host, includeOfficial = true)
            .filter { it.isSponsor }.sortedBy { it.origin == f.ordinary }.map { it.copy(tier = 0) }
        val opened = CopyOnWriteArrayList<String>()
        RelayDial.dial(
            relays = relays, id = host.id, token = { f.mainToken }, timeoutMs = 2_000,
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
            token = { "kr1.account" },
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
    fun `a node worth moving to is asked before the rest of its tier, even while it cools down`() = runBlocking {
        for (coolingDown in listOf(false, true)) {
            val opened = CopyOnWriteArrayList<String>()
            val near = RelayEndpoint(origin = "https://s-1.example.com", tier = 0, isSponsor = true, coolingDown = coolingDown)
            RelayDial.dial(
                relays = listOf(
                    RelayEndpoint(origin = "https://jp-1.example.com", tier = 0),
                    near.copy(isWorthMoving = true),
                ),
                id = "a".repeat(26),
                token = { "kr1.account" },
                timeoutMs = 2_000,
                mode = RelayRoutingMode.PRIORITY,
                open = { url, _ ->
                    opened.add(url.substringAfter("//").substringBefore("."))
                    RefusingSocket(4404, CopyOnWriteArrayList())
                },
            )
            assertEquals(listOf("s-1", "jp-1"), opened.toList())
        }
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
                    token = { "kr1.account" },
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
                token = { "kr1.account" },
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
