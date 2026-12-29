package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import java.io.File
import java.nio.file.Files

@OptIn(ExperimentalCoroutinesApi::class)
class RelayRegionStalePreferTest {
    private val testSeed = ByteArray(32) { (0x41 + it).toByte() }
    private val testPublicKey = CryptoPrimitives.ed25519PublicKey(testSeed)
    private val testKeys = mapOf("k1" to Base64Url.encode(testPublicKey))

    private fun signRegionList(serial: Int, regionsJson: String): SignedRegionList {
        val payloadJson = """{"v":1,"serial":$serial,"issuedAt":1770000000,"regions":$regionsJson}"""
        val payload = Base64Url.encode(payloadJson.toByteArray(Charsets.UTF_8))
        val msg = (RelayRegions.CONTEXT + payload).toByteArray(Charsets.UTF_8)
        val sig = Base64Url.encode(CryptoPrimitives.ed25519Sign(testSeed, msg))
        return SignedRegionList(key = "k1", payload = payload, signature = sig)
    }

    @Test
    fun `signed lists stay within the 16 KiB envelope limit`() {
        fun envelope(size: Int) = SignedRegionList.fromJson(
            jsonObj("key" to "k1", "payload" to "A".repeat(size), "signature" to "AA"),
        )
        assertNotNull(envelope(8 * 1024))
        assertNotNull(envelope(16 * 1024))
        assertNull(envelope(16 * 1024 + 1))
        assertNull(envelope(32 * 1024))
        assertNull(envelope(64 * 1024))
        assertNull(envelope(64 * 1024 + 1))
    }

    @Test
    fun `preferMessage suppresses stale local list after newer host serial and resumes after refresh`() =
        checkRefresh(notModified = false)

    @Test
    fun `a stale 304 falls back to a mirror without sending it account credentials`() =
        checkRefresh(notModified = true)

    private fun checkRefresh(notModified: Boolean) = runTest {
        val dir = Files.createTempDirectory("yuyu-region-stale-prefer").toFile()
        try {
            val main = "https://relay.example.test"
            val hkOrigin = "https://hk-1.relay.example.test"
            val shOrigin = "https://sh-1.relay.example.test"
            val regionsJson = """[
                {"id":"hk-1","name":"Hong Kong","url":"$hkOrigin","state":"active","penaltyMs":0},
                {"id":"sh-1","name":"Shanghai","url":"$shOrigin","state":"active","penaltyMs":0},
                {"id":"main","name":"Main","url":"$main","state":"active","penaltyMs":0}
            ]"""
            val signed10 = signRegionList(serial = 10, regionsJson = regionsJson)
            val signed12 = signRegionList(serial = 12, regionsJson = regionsJson)

            var now = 1_770_000_000_000L
            var currentAnswer = signed10
            val releaseRefresh = CompletableDeferred<Unit>()
            val mirrorRequests = mutableListOf<Map<String, String>>()

            val service = RelayRegionService(
                main = main,
                keys = testKeys,
                file = File(dir, "regions.json"),
                accessToken = { "oauth" },
                exchangeRelayToken = {
                    RelayToken("kr1.tok", now + 3_600_000L, nodeTokens = nodeTokens(listOf("hk-1", "sh-1")))
                },
                fetcher = AccountHttpFetcher { req ->
                    when {
                        req.url.endsWith(Relay.INFO_PATH) ->
                            AccountHttpResponse(200, """{"relay":"yuyu","features":["relay-tokens","regions"]}""".toByteArray())
                        req.url == main + Relay.REGIONS_PATH && currentAnswer == signed12 && notModified ->
                            AccountHttpResponse(304, ByteArray(0))
                        req.url.endsWith(Relay.REGIONS_PATH) -> {
                            if (req.url != main + Relay.REGIONS_PATH) mirrorRequests.add(req.headers)
                            if (currentAnswer == signed12) releaseRefresh.await()
                            val body = Json.encodeToString(JsonObject.serializer(), currentAnswer.toJson())
                            AccountHttpResponse(200, body.toByteArray())
                        }
                        else -> AccountHttpResponse(204, ByteArray(0))
                    }
                },
                pinger = { ep ->
                    when (ep.origin) {
                        hkOrigin -> 15
                        shOrigin -> 25
                        else -> 80
                    }
                },
                nowMs = { now },
                dispatcher = StandardTestDispatcher(testScheduler),
            )
            try {
                service.setForeground(true)
                service.setActive(true)
                runCurrent()
                service.measureAll()
                runCurrent()
                assertEquals(signed10.payload, service.preferMessage()?.obj("list")?.str("payload"))

                // Simulate returning from background: host forwards serial 12 while local refresh is in flight.
                now += 60_000L
                currentAnswer = signed12

                val hostMsg = JsonObject(
                    mapOf(
                        "type" to JsonPrimitive("relay.regions"),
                        "list" to signed12.toJson(),
                        "regions" to JsonArray(
                            listOf(
                                jsonObj("id" to "hk-1", "rtt" to 10),
                                jsonObj("id" to "sh-1", "rtt" to 20),
                            ),
                        ),
                    ),
                )
                service.hostRegions("host-1", hostMsg)
                runCurrent()
                if (notModified) {
                    assertEquals(mapOf("Accept" to "application/json"), mirrorRequests.single())
                } else {
                    assertTrue(mirrorRequests.isEmpty())
                }

                // Must not attach the stale serial-10 list to relay.prefer before refresh completes.
                assertNull(service.preferMessage())

                var changeCount = 0
                val watcher = launch { service.changes().collect { changeCount++ } }
                runCurrent()

                releaseRefresh.complete(Unit)
                runCurrent()
                val resumed = service.preferMessage()
                assertNotNull(resumed)
                assertEquals(signed12.payload, resumed?.obj("list")?.str("payload"))
                assertEquals(listOf("hk-1", "sh-1"), resumed?.arr("regions")?.map { (it as JsonPrimitive).content })
                assertTrue(changeCount > 0)
                watcher.cancel()
            } finally {
                service.close()
            }
        } finally {
            dir.deleteRecursively()
        }
    }
}
