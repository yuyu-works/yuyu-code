package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strList
import com.anzhiyu.yuyucode.kit.instance.EgressBlockReason
import com.anzhiyu.yuyucode.kit.instance.EgressCategory
import com.anzhiyu.yuyucode.kit.instance.InstanceEgressBlockedException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class RelayRestTest {
    @TestFactory
    fun `shared relay rest vectors in milliseconds`(): List<DynamicTest> {
        val vectors = loadTestResourceJson("relay-rest-vectors.json")
        val main = checkNotNull(vectors.str("main"))
        return checkNotNull(vectors.arr("cases")).map { scenario ->
            DynamicTest.dynamicTest(scenario.str("name")) {
                var history = RelayHistory.empty
                for (step in checkNotNull(scenario.arr("events"))) {
                    val now = checkNotNull(step.long("at"))
                    val url = step.str("url").orEmpty()
                    history = when (step.str("kind")) {
                        "network" -> history.networkChanged(now)
                        "stable" -> history.stable(url, now - checkNotNull(step.long("since")))
                        "unreachable", "dropped" -> history.failed(url, main, now)
                        "joined" -> history.joined(url, now)
                        "answered", "closed", "check" -> history
                        else -> error("Unknown relay event $step")
                    }
                    val node = history.nodes[url]
                    val context = step.toString()
                    step.int("failures")?.let { assertEquals(it, node?.failures?.size ?: 0, context) }
                    step.int("joins")?.let { assertEquals(it, node?.joins?.size ?: 0, context) }
                    step.int("rests")?.let { assertEquals(it, node?.rests ?: 0, context) }
                    step.long("until")?.let { assertEquals(it, node?.until ?: 0L, context) }
                    if (step.arr("available") != null) {
                        val candidates = if (step.arr("candidates") == null) vectors.strList("nodes") else step.strList("candidates")
                        val actual = history.available(candidates, main, step.str("manual"), now) { it }
                        assertEquals(step.strList("available"), actual, context)
                    }
                }
            }
        }
    }

    private val catalog = loadTestResourceJson("node-vectors.json")
    private val lists = checkNotNull(catalog.obj("lists"))
    private val main = checkNotNull(lists.str("main"))
    private val near = "https://198.51.100.20:24443"
    private val far = "https://198.51.100.30:24443"
    private val sponsor = "https://1.2.3.4:24443"
    private val otherSponsor = "https://1.2.3.8:20001"
    private val host = HostRelay(id = "a".repeat(26), urls = listOf(main, near, far))
    private val probes = mutableListOf<AccountHttpRequest>()
    private var retry: suspend (String) -> Unit = {}
    private var stored: String? = null
    private var speed = 10
    private val TestScope.now get() = 1_797_500_100_000L + testScheduler.currentTime
    private fun TestScope.history() = checkNotNull(RelayHistory.restore(stored, now))

    private var response = checkNotNull(lists.obj("response"))

    private suspend fun TestScope.start(
        grants: List<String> = listOf("gz-1", "jp-1", "s-1a2b3c4d", "s-5e6f7a8b"),
    ): RelayRegionService {
        val key = checkNotNull(catalog.obj("key"))
        val service = RelayRegionService(
            main = main,
            keys = mapOf(checkNotNull(key.str("id")) to checkNotNull(key.str("publicKey"))),
            accessToken = { "access" },
            exchangeRelayToken = {
                RelayToken("kr1.test", now + 3_600_000, nodeTokens = nodeTokens(grants))
            },
            fetcher = AccountHttpFetcher { request ->
                when {
                    request.url.endsWith(Relay.INFO_PATH) ->
                        AccountHttpResponse(200, """{"relay":"yuyu","features":["relay-tokens","regions"]}""".toByteArray())
                    request.url.endsWith(Relay.REGIONS_PATH) ->
                        AccountHttpResponse(200, response.toString().toByteArray())
                    request.url.endsWith(Relay.PING_PATH) -> {
                        probes.add(request)
                        retry(request.url.removeSuffix(Relay.PING_PATH))
                        AccountHttpResponse(429, byteArrayOf())
                    }
                    else -> AccountHttpResponse(204, byteArrayOf())
                }
            },
            pinger = { if (it.origin == near || it.origin == sponsor) speed else 90 },
            dispatcher = StandardTestDispatcher(testScheduler),
            nowMs = { now },
            readRelayRest = { stored },
            writeRelayRest = { stored = it },
        )
        service.setActive(true)
        service.setForeground(true)
        runCurrent()
        service.seedHostRegions(host.id, host.urls)
        return service
    }

    @Test
    fun `rests survive reopening and keep named routes out of automatic choices`() = runTest {
        val first = start()
        try {
            first.dialed(near, RelayAttempt.ANSWERED)
            first.failed(near, unexpected = false)
            first.drained(near)
            first.failed(near)
            assertTrue(history().nodes.isEmpty())
            advanceTimeBy(16 * 60_000L)
            first.dialed(near, RelayAttempt.JOINED)
            first.failed(near)
            repeat(2) { first.dialed(near, RelayAttempt.UNREACHABLE) }
            assertEquals(1, history().nodes[near]?.joins?.size)
            assertEquals(1, history().nodes[near]?.rests)
        } finally {
            first.close()
        }
        val service = start()
        try {
            assertFalse(service.isCoolingDown(near))
            assertEquals(10, service.snapshot().roundTripFor(near))
            assertEquals(listOf("jp-1"), service.preferMessage().strList("regions"))
            assertFalse(service.ranked(host.id).orEmpty().any { it.origin == near })
            suspend fun routes(excluding: String? = null) =
                service.rankedEndpoints(host.id, host, true, excluding = excluding, lastRelay = near).map { it.origin }
            assertEquals(setOf(main, far), routes().toSet())
            assertEquals(listOf(main), routes(excluding = far))
            val lane = service.rankedDataLaneEndpoints(host.id, host, true, DataLaneRelayPolicy.ANY)
            assertEquals(setOf(main, far), lane.endpoints.map { it.origin }.toSet())
            service.setPreference(RelayPreference.Official("gz-1"))
            assertEquals(near, routes().first())
            assertEquals("gz-1", service.preferMessage().strList("regions").first())
        } finally {
            service.close()
        }
    }

    @Test
    fun `bad or newer local data neither bars nodes nor gets overwritten`() = runTest {
        val valid = """{"version":1,"nodes":{"$near":{"failures":[0,2,3],"joins":[0],"rests":1,"until":86400011,"lastFailure":null}}}"""
        val recent = checkNotNull(RelayHistory.restore(valid, 86_400_001)).nodes[near]
        assertEquals(listOf(2L, 3L), recent?.failures)
        assertTrue(checkNotNull(recent).joins.isEmpty())
        for (raw in listOf("{", valid.replace("version\":1", "version\":2"), valid.replace("86400011", (now + 86_400_000).toString()))) {
            stored = raw
            val service = start()
            try {
                assertTrue(near in service.rankedEndpoints(host.id, host, true).map { it.origin })
                service.dialed(near, RelayAttempt.JOINED)
                assertEquals(raw, stored)
            } finally {
                service.close()
            }
        }
    }

    @Test
    fun `sponsor times stay fresh but preferences and legs omit resting nodes across both lists`() = runTest {
        val service = start()
        try {
            repeat(3) { service.failed(sponsor) }
            advanceTimeBy(16 * 60_000L)
            speed = 5
            service.measureAll()
            assertEquals(5, service.snapshot().roundTripFor(sponsor))
            val message = service.preferSponsorMessage()
            assertEquals(listOf("s-5e6f7a8b"), message.strList("regions"))
            assertEquals(listOf("s-5e6f7a8b"), message.arr("rtts")?.map { it.str("id") })
            service.setPreference(RelayPreference.Official("s-1a2b3c4d"))
            assertEquals("s-1a2b3c4d", service.preferSponsorMessage().strList("regions").first())
            service.setPreference(RelayPreference.Automatic)
            repeat(3) { service.failed(otherSponsor) }
            assertNull(service.preferSponsorMessage())
            for (origin in listOf(near, far)) {
                advanceTimeBy(31_000)
                repeat(3) { service.failed(origin) }
            }
            service.clearTransientCooldowns()
            assertEquals(2, service.preferSponsorMessage().strList("regions").size)
            assertEquals(2, service.preferMessage().strList("regions").size)
        } finally {
            service.close()
        }
    }

    @Test
    fun `one pinned probe per resting node on return and at expiry`() = runTest {
        val service = start()
        try {
            repeat(3) { service.failed(near) }
            advanceTimeBy(31_000)
            repeat(3) { service.failed(far) }
            service.setForeground(false)
            retry = { if (it == near) throw IOException() }
            service.onNetworkRecovered()
            runCurrent()
            assertTrue(probes.isEmpty())
            assertEquals(1, history().nodes[near]?.rests)
            service.setForeground(true)
            runCurrent()
            assertEquals(listOf(near, far).sorted(), probes.map { it.url.removeSuffix(Relay.PING_PATH) }.sorted())
            for (probe in probes) {
                val region = service.regionMeta(probe.url.removeSuffix(Relay.PING_PATH))
                assertEquals(checkNotNull(region?.pin), probe.pin)
                assertTrue(probe.headers.isEmpty())
            }
            assertEquals(now + 14_400_000, history().nodes[near]?.until)
            assertEquals(0L, history().nodes[far]?.until)
            service.measureAll()
            advanceTimeBy(14_400_000)
            assertEquals(2, probes.size)
            runCurrent()
            assertEquals(3, probes.size)
            assertEquals(now + 86_400_000, history().nodes[near]?.until)
            service.stable(near, 599_999)
            assertEquals(3, history().nodes[near]?.rests)
            service.stable(near, 600_000)
            assertNull(history().nodes[near])
        } finally {
            service.close()
        }
    }

    @Test
    fun `expiry waits for foreground and never probes an unverified address`() = runTest {
        val unknown = "https://unknown.example.org"
        var seed = RelayHistory.empty
        for (origin in listOf(near, unknown)) {
            repeat(3) { seed = seed.failed(origin, main, now) }
            advanceTimeBy(31_000)
        }
        stored = seed.encode()
        val service = start()
        try {
            service.setForeground(false)
            advanceTimeBy(3_600_000)
            assertTrue(probes.isEmpty())
            service.setForeground(true)
            runCurrent()
            assertEquals(listOf(near + Relay.PING_PATH), probes.map { it.url })
            assertEquals(0L, history().nodes[near]?.until)
        } finally {
            service.close()
        }
    }

    @Test
    fun `a replacement list withdraws both scheduled and outstanding probes despite cached origins`() = runTest {
        val service = start()
        val gate = CompletableDeferred<Unit>()
        var cancelled = false
        try {
            repeat(3) { service.failed(near) }
            retry = {
                try {
                    gate.await()
                } finally {
                    cancelled = true
                }
            }
            service.onNetworkRecovered()
            runCurrent()
            assertEquals(1, probes.size)
            advanceTimeBy(31_000)
            repeat(3) { service.failed(sponsor) }
            fun signed(name: String) = checkNotNull(lists.arr("cases")?.first { it.str("name") == name }?.obj("signed"))
            val official = signed("main alone, which turns the nodes off")
            val sponsors = signed("an empty sponsors' list, which turns the sponsor nodes off")
            response = JsonObject(official + ("sponsors" to sponsors))
            service.measureAll()
            runCurrent()
            assertTrue(service.isOfficialOrigin(near))
            assertTrue(cancelled)
            advanceTimeBy(3_600_001)
            service.onNetworkRecovered()
            runCurrent()
            assertEquals(listOf(near + Relay.PING_PATH), probes.map { it.url })
            assertEquals(1, history().nodes[near]?.rests)
        } finally {
            service.close()
        }
    }

    @Test
    fun `rotating the signed pin cancels the outstanding request and uses only the new pin`() = runTest {
        val fixture = RdTestCatalog("reader", nowMs = { now }, dispatcher = StandardTestDispatcher(testScheduler))
        val service = fixture.service
        val gate = CompletableDeferred<Unit>()
        val oldPin = fixture.pin
        var cancelled = false
        fixture.onPing = { request ->
            probes.add(request)
            if (request.pin == oldPin) {
                try {
                    gate.await()
                } finally {
                    cancelled = true
                }
            }
        }
        try {
            service.setActive(true)
            service.setForeground(true)
            runCurrent()
            repeat(3) { service.failed(fixture.ordinary) }
            service.onNetworkRecovered()
            runCurrent()
            assertEquals(listOf(oldPin), probes.map { it.pin })
            fixture.serial++
            fixture.pin = Base64Url.encode(ByteArray(32) { 7 })
            service.measureAll()
            runCurrent()
            assertTrue(cancelled)
            assertEquals(listOf(oldPin, fixture.pin), probes.map { it.pin })
        } finally {
            service.close()
        }
    }

    @Test
    fun `an ungranted node cannot suppress the only granted regional fallback`() = runTest {
        val service = start(grants = listOf("gz-1"))
        try {
            repeat(3) { service.failed(near) }
            service.clearTransientCooldowns()
            val cold = host.copy(urls = listOf(main))
            val expected = setOf(main, near)
            assertEquals(expected, service.rankedEndpoints("cold", cold, true).map { it.origin }.toSet())
            val lane = service.rankedDataLaneEndpoints("cold", cold, true, DataLaneRelayPolicy.ANY)
            assertEquals(expected, lane.endpoints.map { it.origin }.toSet())
            assertEquals(expected, service.fastestActiveRegions().map { it.origin }.toSet())
            assertEquals(expected, service.ranked(host.id).orEmpty().map { it.origin }.toSet())
            assertEquals(listOf("gz-1"), service.preferMessage().strList("regions"))
        } finally {
            service.close()
        }
    }

    @Test
    fun `pending peers count for rest fallback only after the shared lookup grants them access`() = runTest {
        for ((grantFar, stalePin) in listOf(false to false, true to false, true to true)) {
            stored = null
            val service = start(grants = if (grantFar) listOf("gz-1", "jp-1") else listOf("gz-1"))
            try {
                service.setForeground(false)
                advanceTimeBy(60_000)
                repeat(3) { service.failed(near) }
                advanceTimeBy(3_540_001)
                val cold = host.copy(urls = listOf(main))
                val pending = service.rankedEndpoints("cold", cold, true, awaitingToken = true).map {
                    if (stalePin && it.origin == far) it.copy(pin = "old") else it
                }
                assertTrue(pending.any { it.origin == near && it.token == null })
                assertTrue(pending.any { it.origin == far && it.token == null })

                val opened = mutableSetOf<String>()
                var lookups = 0
                val access = RemoteChannel.RelayAccess(
                    main = main, regions = service,
                    token = {
                        lookups++
                        service.token(it)
                    },
                    open = { url, _ ->
                        opened.add(url)
                        throw IOException()
                    },
                )
                access.dial(
                    id = host.id, timeoutMs = 5_000, tokenTimeoutMs = 5_000,
                    clock = RelayTokenWait { testScheduler.currentTime },
                    plan = { pending to RelayRoutingMode.AUTO },
                )
                assertEquals(1, lookups)
                val expected = setOf(main, if (grantFar && !stalePin) far else near)
                assertEquals(expected.map { Relay.socketUrl(it, Relay.connectPath(host.id)) }.toSet(), opened)
            } finally {
                service.close()
            }
        }
    }

    @Test
    fun `egress denial neither extends a rest nor starts a retry loop`() = runTest {
        val service = start()
        try {
            repeat(3) { service.failed(near) }
            retry = { throw InstanceEgressBlockedException(it, EgressCategory.RELAY, EgressBlockReason.RELAY_NOT_ALLOWED) }
            advanceTimeBy(3_600_001)
            service.measureAll()
            runCurrent()
            assertEquals(1, probes.size)
            assertEquals(3, history().nodes[near]?.failures?.size)
            assertEquals(1, history().nodes[near]?.rests)
            assertEquals(0L, history().nodes[near]?.until)
            assertTrue(near in service.ranked(host.id).orEmpty().map { it.origin })
            service.onNetworkRecovered()
            runCurrent()
            assertEquals(1, probes.size)
        } finally {
            service.close()
        }
    }

    @Test
    fun `a socket blocked by instance policy reports no node failure`() = runTest {
        val attempts = mutableListOf<RelayAttempt>()
        val result = RelayDial.dial(
            relays = listOf(RelayEndpoint(near)), id = host.id, token = { "token" }, timeoutMs = 5_000,
            open = { url, _ -> throw InstanceEgressBlockedException(url, EgressCategory.RELAY, EgressBlockReason.POLICY_DISABLED) },
            attempted = { _, attempt -> attempts.add(attempt) },
        )
        assertEquals(RelayDialResult.Unreachable, result)
        assertTrue(attempts.isEmpty())
    }

    @Test
    fun `a newer join supersedes an outstanding retry`() = runTest {
        val service = start()
        val gate = CompletableDeferred<Unit>()
        try {
            repeat(3) { service.failed(near) }
            retry = { gate.await(); throw IOException() }
            service.onNetworkRecovered()
            runCurrent()
            assertEquals(1, probes.size)
            val found = service.snapshot().regions.filterNot { it.isSponsor }.map { it.endpoint }
            suspend fun discovery() = service.authorized(found).map { it.origin }
            assertFalse(near in discovery())
            assertEquals(listOf("jp-1"), service.preferMessage().strList("regions"))
            service.setPreference(RelayPreference.Official("gz-1"))
            assertTrue(near in discovery())
            service.dialed(near, RelayAttempt.JOINED)
            service.setPreference(RelayPreference.Automatic)
            assertTrue(near in discovery())
            gate.complete(Unit)
            runCurrent()
            assertEquals(0L, history().nodes[near]?.until)
            assertEquals(1, history().nodes[near]?.rests)
        } finally {
            service.close()
        }
    }
}
