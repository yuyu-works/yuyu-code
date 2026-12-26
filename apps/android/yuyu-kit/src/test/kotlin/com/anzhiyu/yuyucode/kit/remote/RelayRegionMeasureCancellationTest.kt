package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * The service measures on every tick and once more, apart from it, when it reads a new list. All of
 * it runs on the test's clock, so that `runCurrent()` ends both before the next step: left over, the
 * second would take the blocked ping, which going to the background does not cancel.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class RelayRegionMeasureCancellationTest {

    private val testSeed = ByteArray(32) { (0x51 + it).toByte() }
    private val testPublicKey = CryptoPrimitives.ed25519PublicKey(testSeed)
    private val testKeys = mapOf("k1" to Base64Url.encode(testPublicKey))

    private fun signRegionList(serial: Int, regionsJson: String): SignedRegionList {
        val payloadJson = """{"v":1,"serial":$serial,"issuedAt":1763200000,"regions":$regionsJson}"""
        val payload = Base64Url.encode(payloadJson.toByteArray(Charsets.UTF_8))
        val msg = (RelayRegions.CONTEXT + payload).toByteArray(Charsets.UTF_8)
        val sig = Base64Url.encode(CryptoPrimitives.ed25519Sign(testSeed, msg))
        return SignedRegionList(key = "k1", payload = payload, signature = sig)
    }

    @Test
    fun `without a host only the first pass runs until a noncellular network is known`() = runTest {
        val signed = signRegionList(1, """[
            {"id":"near","name":"Near","url":"https://near.relay.test","group":"community","state":"active"}
        ]""")
        var count = 0
        val service = RelayRegionService(
            main = "https://main.relay.test", keys = testKeys,
            accessToken = { "oauth" },
            exchangeRelayToken = { RelayToken("kr1.tok", Long.MAX_VALUE, nodeTokens = nodeTokens(listOf("near"))) },
            fetcher = AccountHttpFetcher { req ->
                when {
                    req.url.endsWith(Relay.INFO_PATH) ->
                        AccountHttpResponse(200, """{"relay":"yuyu","features":["relay-tokens","regions"]}""".toByteArray())
                    req.url.endsWith(Relay.REGIONS_PATH) -> AccountHttpResponse(200, signed.toJson().toString().toByteArray())
                    else -> AccountHttpResponse(204, ByteArray(0))
                }
            },
            pinger = { count++; 40 },
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            service.setActive(true)
            service.setForeground(true)
            runCurrent()
            val first = count
            assertTrue(first > 0)
            advanceTimeBy(5_000)
            assertEquals(first, count)
            service.cellularOnly = true
            service.measureAll()
            runCurrent()
            val cellular = count
            assertTrue(cellular > first)
            advanceTimeBy(5_000)
            assertEquals(cellular, count)
            service.cellularOnly = false
            advanceTimeBy(5_000)
            assertEquals(cellular + PathTimes.WAITS_LEAST, count)
        } finally {
            service.close()
        }
    }

    @Test
    fun `relay prefer puts the steady node first after the foreground samples arrive`() = runTest {
        val dir = Files.createTempDirectory("yuyu-waits").toFile()
        val signed = signRegionList(1, """[
            {"id":"near","name":"Near","url":"https://near.relay.test","group":"community","state":"active"},
            {"id":"far","name":"Far","url":"https://far.relay.test","group":"community","state":"active"}
        ]""")
        var nearPings = 0
        val service = RelayRegionService(
            main = "https://main.relay.test", keys = testKeys, file = dir.resolve("regions.json"),
            accessToken = { "oauth" },
            exchangeRelayToken = {
                RelayToken("kr1.tok", System.currentTimeMillis() + 3_600_000,
                    nodeTokens = nodeTokens(listOf("near", "far")))
            },
            fetcher = AccountHttpFetcher { req ->
                when {
                    req.url.endsWith(Relay.INFO_PATH) ->
                        AccountHttpResponse(200, """{"relay":"yuyu","features":["relay-tokens","regions"]}""".toByteArray())
                    req.url.endsWith(Relay.REGIONS_PATH) -> AccountHttpResponse(200, signed.toJson().toString().toByteArray())
                    else -> AccountHttpResponse(204, ByteArray(0))
                }
            },
            pinger = { ep ->
                if (ep.origin == "https://near.relay.test") {
                    if (++nearPings in listOf(5, 10, 15)) 660 else 230
                } else 300
            },
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            service.cellularOnly = false
            service.setActive(true)
            service.setForeground(true)
            runCurrent()
            service.measureAll()
            assertEquals("""["near","far"]""", service.preferMessage()?.get("regions").toString())
            advanceTimeBy(4_001)
            assertEquals("""["far","near"]""", service.preferMessage()?.get("regions").toString())
            assertEquals(230, service.snapshot().roundTripFor("https://near.relay.test"))
            val before = nearPings
            service.setForeground(false)
            service.measureAll()
            advanceTimeBy(5_000)
            assertEquals(before, nearPings)
        } finally {
            service.close()
            dir.deleteRecursively()
        }
    }

    @Test
    fun `cancelling measureAll mid-ping releases measuring so subsequent speed tests run`() = runTest {
        val dir = Files.createTempDirectory("yuyu-measure-cancel-test").toFile()
        try {
            val main = "https://main.relay.test"
            val sgOrigin = "https://sg-1.relay.test"
            val signed = signRegionList(
                serial = 1,
                regionsJson = """[
                    {"id":"sg-1","name":"Singapore","url":"$sgOrigin","group":"community","state":"active"}
                ]""",
            )
            val blockPing = AtomicBoolean(false)
            val pingEntered = CompletableDeferred<Unit>()
            val pingCancelled = CompletableDeferred<Unit>()
            val pingCount = AtomicInteger(0)
            val nextRtt = AtomicInteger(20)
            val listReadCount = AtomicInteger(0)

            val service = RelayRegionService(
                main = main,
                keys = testKeys,
                file = dir.resolve("regions.json"),
                accessToken = { "oauth" },
                exchangeRelayToken = {
                    RelayToken(
                        token = "kr1.tok",
                        expiresAtMs = System.currentTimeMillis() + 3_600_000L,
                        relayGroups = listOf(RelayGroup.COMMUNITY),
                        nodeTokens = nodeTokens(listOf("sg-1")),
                    )
                },
                fetcher = AccountHttpFetcher { req ->
                    when {
                        req.url.endsWith(Relay.INFO_PATH) ->
                            AccountHttpResponse(200, """{"relay":"yuyu","features":["relay-tokens","regions"]}""".toByteArray())
                        req.url.endsWith(Relay.REGIONS_PATH) -> {
                            if (listReadCount.getAndIncrement() == 0) {
                                AccountHttpResponse(
                                    200,
                                    Json.encodeToString(JsonObject.serializer(), signed.toJson()).toByteArray(),
                                    headers = mapOf("etag" to "\"v1\""),
                                )
                            } else {
                                AccountHttpResponse(304, ByteArray(0))
                            }
                        }
                        else -> AccountHttpResponse(204, ByteArray(0))
                    }
                },
                pinger = { ep ->
                    if (ep.origin == sgOrigin) {
                        pingCount.incrementAndGet()
                        if (blockPing.get()) {
                            pingEntered.complete(Unit)
                            try {
                                awaitCancellation()
                            } catch (e: CancellationException) {
                                pingCancelled.complete(Unit)
                                throw e
                            }
                        }
                        nextRtt.get()
                    } else {
                        10
                    }
                },
                dispatcher = StandardTestDispatcher(testScheduler),
            )
            try {
                // Initial load + measurement settles the signed list and initial RTT.
                service.setActive(true)
                service.setForeground(true)
                runCurrent()
                assertEquals(20, service.snapshot().roundTripFor(sgOrigin))

                // Cancel a manual speed test (e.g., user closes Connection settings) mid-ping.
                blockPing.set(true)
                val cancelledJob = launch { service.measureAll() }
                runCurrent()
                assertTrue(pingEntered.isCompleted)
                cancelledJob.cancelAndJoin()
                runCurrent()
                assertTrue(pingCancelled.isCompleted)

                // Subsequent manual speed test must NOT skip sg-1 due to stale `measuring`.
                blockPing.set(false)
                nextRtt.set(42)
                val callsBeforeRetry = pingCount.get()
                service.measureAll()

                assertTrue(pingCount.get() > callsBeforeRetry, "Expected subsequent measureAll() to re-ping $sgOrigin")
                assertEquals(42, service.snapshot().roundTripFor(sgOrigin))
            } finally {
                service.close()
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `backgrounding mid-tick cancels measure and still allows later measurements`() = runTest {
        val dir = Files.createTempDirectory("yuyu-measure-bg-cancel-test").toFile()
        try {
            val main = "https://main.relay.test"
            val hkOrigin = "https://hk-1.relay.test"
            val signed = signRegionList(
                serial = 1,
                regionsJson = """[
                    {"id":"hk-1","name":"Hong Kong","url":"$hkOrigin","group":"community","state":"active"}
                ]""",
            )
            val clock = AtomicLong(1_763_200_000_000L)
            val blockPing = AtomicBoolean(false)
            val pingEntered = CompletableDeferred<Unit>()
            val pingCancelled = CompletableDeferred<Unit>()
            val nextRtt = AtomicInteger(18)
            val listReadCount = AtomicInteger(0)

            val service = RelayRegionService(
                main = main,
                keys = testKeys,
                file = dir.resolve("regions.json"),
                accessToken = { "oauth" },
                exchangeRelayToken = {
                    RelayToken(
                        token = "kr1.tok",
                        expiresAtMs = clock.get() + 3_600_000L,
                        relayGroups = listOf(RelayGroup.COMMUNITY),
                        nodeTokens = nodeTokens(listOf("hk-1")),
                    )
                },
                fetcher = AccountHttpFetcher { req ->
                    when {
                        req.url.endsWith(Relay.INFO_PATH) ->
                            AccountHttpResponse(200, """{"relay":"yuyu","features":["relay-tokens","regions"]}""".toByteArray())
                        req.url.endsWith(Relay.REGIONS_PATH) -> {
                            if (listReadCount.getAndIncrement() == 0) {
                                AccountHttpResponse(
                                    200,
                                    Json.encodeToString(JsonObject.serializer(), signed.toJson()).toByteArray(),
                                    headers = mapOf("etag" to "\"v1\""),
                                )
                            } else {
                                AccountHttpResponse(304, ByteArray(0))
                            }
                        }
                        else -> AccountHttpResponse(204, ByteArray(0))
                    }
                },
                pinger = { ep ->
                    if (ep.origin == hkOrigin) {
                        if (blockPing.get()) {
                            pingEntered.complete(Unit)
                            try {
                                awaitCancellation()
                            } catch (e: CancellationException) {
                                pingCancelled.complete(Unit)
                                throw e
                            }
                        }
                        nextRtt.get()
                    } else {
                        10
                    }
                },
                nowMs = { clock.get() },
                dispatcher = StandardTestDispatcher(testScheduler),
            )
            try {
                service.setActive(true)
                service.setForeground(true)
                runCurrent()
                assertEquals(18, service.snapshot().roundTripFor(hkOrigin))

                // Advance past the 4h re-measure interval and foreground again so tick() runs measure().
                service.setForeground(false)
                clock.addAndGet(5 * 60 * 60_000L)
                blockPing.set(true)
                service.setForeground(true)
                runCurrent()
                assertTrue(pingEntered.isCompleted)

                // Moving to background cancels tickerJob mid-ping.
                service.setForeground(false)
                runCurrent()
                assertTrue(pingCancelled.isCompleted)

                // Returning to foreground and measuring again must succeed instead of skipping hk-1.
                blockPing.set(false)
                nextRtt.set(35)
                service.setForeground(true)
                runCurrent()
                assertEquals(35, service.snapshot().roundTripFor(hkOrigin))
            } finally {
                service.close()
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `cancelling measureAll mid-ping on own relay releases measuringOwn so subsequent speed tests run`() = runTest {
        val dir = Files.createTempDirectory("yuyu-measure-own-cancel-test").toFile()
        try {
            val ownOrigin = "https://own.example.com:8443"
            val ownEp = OwnRelayEndpoint(url = ownOrigin, id = "own_1", name = "Self-hosted")
            val blockPing = AtomicBoolean(false)
            val pingEntered = CompletableDeferred<Unit>()
            val pingCancelled = CompletableDeferred<Unit>()
            val pingCount = AtomicInteger(0)
            val nextRtt = AtomicInteger(15)

            val service = RelayRegionService(
                main = "https://main.relay.test",
                keys = testKeys,
                file = dir.resolve("regions.json"),
                accessToken = { null },
                exchangeRelayToken = { error("not used for own relay") },
                fetcher = AccountHttpFetcher { AccountHttpResponse(204, ByteArray(0)) },
                pinger = { ep ->
                    if (ep.origin == ownOrigin) {
                        pingCount.incrementAndGet()
                        if (blockPing.get()) {
                            pingEntered.complete(Unit)
                            try {
                                awaitCancellation()
                            } catch (e: CancellationException) {
                                pingCancelled.complete(Unit)
                                throw e
                            }
                        }
                        nextRtt.get()
                    } else {
                        null
                    }
                },
                dispatcher = StandardTestDispatcher(testScheduler),
            )
            try {
                service.setForeground(true)
                service.registerOwnRelays(listOf(ownEp))
                runCurrent()
                assertEquals(15, service.snapshot().ownRoundTripFor(ownOrigin))

                blockPing.set(true)
                val cancelledJob = launch { service.measureAll() }
                runCurrent()
                assertTrue(pingEntered.isCompleted)
                cancelledJob.cancelAndJoin()
                runCurrent()
                assertTrue(pingCancelled.isCompleted)

                blockPing.set(false)
                nextRtt.set(28)
                val callsBeforeRetry = pingCount.get()
                service.measureAll()

                assertTrue(pingCount.get() > callsBeforeRetry, "Expected subsequent measureAll() to re-ping $ownOrigin")
                assertEquals(28, service.snapshot().ownRoundTripFor(ownOrigin))
            } finally {
                service.close()
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `exception while recording measure results still releases measuring`() = runTest {
        val dir = Files.createTempDirectory("yuyu-measure-throw-test").toFile()
        try {
            val main = "https://main.relay.test"
            val sgOrigin = "https://sg-1.relay.test"
            val signed = signRegionList(
                serial = 1,
                regionsJson = """[
                    {"id":"sg-1","name":"Singapore","url":"$sgOrigin","group":"community","state":"active"}
                ]""",
            )
            val throwOnNextNow = AtomicBoolean(false)
            val pingCount = AtomicInteger(0)
            val nextRtt = AtomicInteger(21)
            val listReadCount = AtomicInteger(0)
            val clock = AtomicLong(1_763_200_000_000L)

            val service = RelayRegionService(
                main = main,
                keys = testKeys,
                file = dir.resolve("regions.json"),
                accessToken = { "oauth" },
                exchangeRelayToken = {
                    RelayToken(
                        token = "kr1.tok",
                        expiresAtMs = clock.get() + 3_600_000L,
                        relayGroups = listOf(RelayGroup.COMMUNITY),
                        nodeTokens = nodeTokens(listOf("sg-1")),
                    )
                },
                fetcher = AccountHttpFetcher { req ->
                    when {
                        req.url.endsWith(Relay.INFO_PATH) ->
                            AccountHttpResponse(200, """{"relay":"yuyu","features":["relay-tokens","regions"]}""".toByteArray())
                        req.url.endsWith(Relay.REGIONS_PATH) -> {
                            if (listReadCount.getAndIncrement() == 0) {
                                AccountHttpResponse(
                                    200,
                                    Json.encodeToString(JsonObject.serializer(), signed.toJson()).toByteArray(),
                                    headers = mapOf("etag" to "\"v1\""),
                                )
                            } else {
                                AccountHttpResponse(304, ByteArray(0))
                            }
                        }
                        else -> AccountHttpResponse(204, ByteArray(0))
                    }
                },
                pinger = { ep ->
                    if (ep.origin == sgOrigin) {
                        pingCount.incrementAndGet()
                        if (nextRtt.get() == -1) {
                            throwOnNextNow.set(true)
                            33
                        } else {
                            nextRtt.get()
                        }
                    } else {
                        10
                    }
                },
                nowMs = {
                    if (throwOnNextNow.compareAndSet(true, false)) {
                        throw IllegalStateException("simulated failure while recording measurement")
                    }
                    clock.get()
                },
                dispatcher = StandardTestDispatcher(testScheduler),
            )
            try {
                service.setActive(true)
                service.setForeground(true)
                runCurrent()
                assertEquals(21, service.snapshot().roundTripFor(sgOrigin))

                nextRtt.set(-1)
                val failed = runCatching { service.measureAll() }
                assertTrue(failed.isFailure, "Expected measureAll() to propagate simulated recording error")

                nextRtt.set(47)
                val callsBeforeRetry = pingCount.get()
                service.measureAll()
                assertTrue(pingCount.get() > callsBeforeRetry, "Expected subsequent measureAll() to re-ping $sgOrigin")
                assertEquals(47, service.snapshot().roundTripFor(sgOrigin))
            } finally {
                service.close()
            }
        } finally {
            dir.deleteRecursively()
        }
    }
}
