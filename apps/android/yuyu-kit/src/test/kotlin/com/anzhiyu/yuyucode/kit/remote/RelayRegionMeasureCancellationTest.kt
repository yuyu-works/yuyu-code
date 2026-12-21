package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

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
    fun `cancelling measureAll mid-ping releases measuring so subsequent speed tests run`() = runBlocking {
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
            )
            try {
                // Initial load + measurement settles the signed list and initial RTT.
                service.setActive(true)
                service.setForeground(true)
                withTimeout(5_000L) {
                    while (service.snapshot().roundTripFor(sgOrigin) != 20) {
                        kotlinx.coroutines.delay(15)
                    }
                }

                // Cancel a manual speed test (e.g., user closes Connection settings) mid-ping.
                blockPing.set(true)
                val cancelledJob = launch { service.measureAll() }
                withTimeout(5_000L) { pingEntered.await() }
                cancelledJob.cancelAndJoin()
                withTimeout(5_000L) { pingCancelled.await() }

                // Subsequent manual speed test must NOT skip sg-1 due to stale `measuring`.
                blockPing.set(false)
                nextRtt.set(42)
                val callsBeforeRetry = pingCount.get()
                withTimeout(5_000L) { service.measureAll() }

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
    fun `backgrounding mid-tick cancels measure and still allows later measurements`() = runBlocking {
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
                // Short tick interval avoids flakiness if foregrounding races the cancelled tick's finally block.
                timing = RelayRegionService.Timing(firstReportMs = 0L, checkMs = 50L),
                nowMs = { clock.get() },
            )
            try {
                service.setActive(true)
                service.setForeground(true)
                withTimeout(5_000L) {
                    while (service.snapshot().roundTripFor(hkOrigin) != 18) {
                        kotlinx.coroutines.delay(15)
                    }
                }

                // Advance past the 4h re-measure interval and foreground again so tick() runs measure().
                service.setForeground(false)
                clock.addAndGet(5 * 60 * 60_000L)
                blockPing.set(true)
                service.setForeground(true)
                withTimeout(5_000L) { pingEntered.await() }

                // Moving to background cancels tickerJob mid-ping.
                service.setForeground(false)
                withTimeout(5_000L) { pingCancelled.await() }

                // Returning to foreground and measuring again must succeed instead of skipping hk-1.
                blockPing.set(false)
                nextRtt.set(35)
                service.setForeground(true)
                withTimeout(5_000L) {
                    while (service.snapshot().roundTripFor(hkOrigin) != 35) {
                        kotlinx.coroutines.delay(15)
                    }
                }
                assertEquals(35, service.snapshot().roundTripFor(hkOrigin))
            } finally {
                service.close()
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `cancelling measureAll mid-ping on own relay releases measuringOwn so subsequent speed tests run`() = runBlocking {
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
            )
            try {
                service.setForeground(true)
                service.registerOwnRelays(listOf(ownEp))
                withTimeout(5_000L) {
                    while (service.snapshot().ownRoundTripFor(ownOrigin) != 15) {
                        kotlinx.coroutines.delay(15)
                    }
                }

                blockPing.set(true)
                val cancelledJob = launch { service.measureAll() }
                withTimeout(5_000L) { pingEntered.await() }
                cancelledJob.cancelAndJoin()
                withTimeout(5_000L) { pingCancelled.await() }

                blockPing.set(false)
                nextRtt.set(28)
                val callsBeforeRetry = pingCount.get()
                withTimeout(5_000L) { service.measureAll() }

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
    fun `exception while recording measure results still releases measuring`() = runBlocking {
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
            )
            try {
                service.setActive(true)
                service.setForeground(true)
                withTimeout(5_000L) {
                    while (service.snapshot().roundTripFor(sgOrigin) != 21) {
                        kotlinx.coroutines.delay(15)
                    }
                }

                nextRtt.set(-1)
                val failed = runCatching { withTimeout(5_000L) { service.measureAll() } }
                assertTrue(failed.isFailure, "Expected measureAll() to propagate simulated recording error")

                nextRtt.set(47)
                val callsBeforeRetry = pingCount.get()
                withTimeout(5_000L) { service.measureAll() }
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
