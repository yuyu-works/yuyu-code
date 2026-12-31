package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountServiceException
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import org.junit.jupiter.api.assertThrows

@OptIn(ExperimentalCoroutinesApi::class)
class RelayTokenValidityTest {
    private val start = 1_797_500_100_000L
    private val hour = 3_600_000L
    private val expiry = start + hour
    private var clock = start
    private val catalog = loadTestResourceJson("node-vectors.json")
    private val lists = checkNotNull(catalog.obj("lists"))
    private val main = checkNotNull(lists.str("main"))
    private val host = HostRelay(id = "a".repeat(26), urls = listOf(main))

    private fun node(id: String, until: Any?, expires: Long = expiry) =
        jsonObj("token" to nodeToken(id), "expiresAt" to expires, "validUntil" to until)

    private fun account(body: JsonObject, issued: Long = start) = AccountService(
        baseUrl = "https://account.example",
        nowMs = { clock },
        fetcher = AccountHttpFetcher {
            if (clock != issued) throw IOException("Account service unavailable")
            AccountHttpResponse(200, body.toString().toByteArray())
        },
    )

    private suspend fun TestScope.withRelay(
        until: Any?,
        near: JsonObject,
        far: JsonObject,
        check: suspend (RelayRegionService, RelayEndpoint, RelayEndpoint) -> Unit,
    ) {
        clock = start
        val account = account(jsonObj(
            "token" to "kr1.test", "expiresAt" to expiry, "validUntil" to until,
            "relayGroups" to listOf("community", "official"),
            "nodeTokens" to jsonObj("gz-1" to near, "jp-1" to far),
        ))
        val key = checkNotNull(catalog.obj("key"))
        val service = RelayRegionService(
            main = main,
            keys = mapOf(checkNotNull(key.str("id")) to checkNotNull(key.str("publicKey"))),
            accessToken = { null },
            exchangeRelayToken = { account.relayToken("access") },
            nowMs = { clock },
            dispatcher = StandardTestDispatcher(testScheduler),
            pinger = { 20 },
            fetcher = AccountHttpFetcher { request ->
                when (request.url) {
                    main + Relay.INFO_PATH -> AccountHttpResponse(
                        200, """{"relay":"yuyu","features":["relay-tokens","regions"]}""".toByteArray(),
                    )
                    main + Relay.REGIONS_PATH -> AccountHttpResponse(
                        200, checkNotNull(lists.obj("response")).toString().toByteArray(),
                    )
                    else -> AccountHttpResponse(404, byteArrayOf())
                }
            },
        )
        try {
            service.setActive(true)
            service.setForeground(true)
            runCurrent()
            service.setForeground(false)
            assertEquals("kr1.test", service.token())
            val regions = service.snapshot().regions.associateBy { it.id }
            check(service, regions.getValue("gz-1").endpoint, regions.getValue("jp-1").endpoint)
        } finally {
            service.close()
        }
    }

    @Test
    fun eachRelayStopsAtItsOwnDeadlineWhenRenewalFails() = runTest {
        val short = start + 2 * hour
        val primary = start + 3 * hour
        val long = start + 12 * hour
        withRelay(primary, node("gz-1", long), node("jp-1", short)) { service, near, far ->
            clock = expiry
            assertEquals("kr1.test", service.token())
            assertEquals(nodeToken("gz-1"), service.authorizedForDial(near)?.token)
            assertEquals(nodeToken("jp-1"), service.authorizedForDial(far)?.token)
            clock = short
            assertNull(service.authorizedForDial(far))
            assertEquals("kr1.test", service.token())
            clock = primary
            assertNull(service.token())
            val routes = service.rankedEndpoints(host.id, host, includeOfficial = true)
            assertEquals(listOf(near.origin), routes.filter { it.token != null }.map { it.origin })
            clock = long - 1
            assertEquals(nodeToken("gz-1"), service.authorizedForDial(near)?.token)
            clock = long
            assertNull(service.authorizedForDial(near))
        }
    }

    @Test
    fun missingOrInvalidExtensionKeepsTheOriginalExpiryAndLeavesOtherNodesAlone() = runTest {
        val deadline = start + 24 * hour
        for (bad in listOf(null, JsonNull, false, jsonObj(), deadline.toString(), expiry - 1, deadline + 1)) {
            withRelay(bad, node("gz-1", bad), node("jp-1", deadline)) { service, near, far ->
                clock = expiry - 1
                assertEquals("kr1.test", service.token(), "validUntil=$bad")
                assertEquals(nodeToken("gz-1"), service.authorizedForDial(near)?.token)
                clock = expiry
                assertNull(service.token(), "validUntil=$bad")
                assertNull(service.authorizedForDial(near), "validUntil=$bad")
                assertEquals(nodeToken("jp-1"), service.authorizedForDial(far)?.token)
            }
        }
    }

    @Test
    fun aFreshDateAppliesOnlyToTheOrdinaryBatchAndInvalidDatesFallBackToThePhone() = runTest {
        val date = java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME.format(
            java.time.Instant.ofEpochMilli(start).atZone(java.time.ZoneOffset.UTC),
        )
        clock = start + 2 * hour
        for (header in listOf(date, "not a date", "")) {
            val reply = jsonObj("token" to "kr1.test", "expiresAt" to expiry, "validUntil" to start + 12 * hour)
            val client = AccountService(nowMs = { clock }, fetcher = AccountHttpFetcher {
                AccountHttpResponse(200, reply.toString().toByteArray(), mapOf("dAtE" to header))
            })
            val token = client.relayToken("access")
            assertEquals(if (header == date) start else clock, token.serverTimeMs)
            assertEquals(expiry, token.expiresAtMs)
            assertEquals(start + 12 * hour, token.validUntilMs)
            assertNull(client.relayToken("access", rd = true).serverTimeMs)
        }
    }

    @Test
    fun aNodeTokenCannotStandInForTheMainRelay() {
        val invalid = jsonObj("token" to nodeToken("gz-1"), "expiresAt" to expiry, "validUntil" to expiry)
        assertThrows<AccountServiceException> { runTest { account(invalid).relayToken("access") } }
    }

    @Test
    fun extensionCannotReplaceANodesOwnExpiryOrChangeItsDestination() = runTest {
        val end = start + 12 * hour
        val nodeExpiry = expiry + hour
        withRelay(end, node("gz-1", expiry, nodeExpiry), node("gz-1", end)) { service, near, far ->
            clock = expiry
            assertEquals(nodeToken("gz-1"), service.authorizedForDial(near)?.token)
            assertNull(service.authorizedForDial(far))
            clock = nodeExpiry
            assertNull(service.authorizedForDial(near))
            assertEquals("kr1.test", service.token())
        }
    }

    @Test
    fun desktopRefreshDoesNotReplaceTheLongLivedOrdinaryCredential() = runTest {
        val fixture = RdTestCatalog("reader", { clock }, dispatcher = StandardTestDispatcher(testScheduler),
            ordinaryExchange = {
                if (clock != start) throw IOException()
                RelayToken("kr1.ordinary", expiry, validUntilMs = start + 12 * hour)
            })
        val service = fixture.service
        try {
            service.setActive(true)
            assertEquals("kr1.ordinary", service.token())
            val desktop = checkNotNull(service.rdGrant())
            assertEquals(expiry, desktop.expiresAtMs)
            clock = expiry
            assertFalse(desktop.validForDial(clock))
            assertEquals("kr1.ordinary", service.token())
            assertTrue(checkNotNull(service.rdGrant()).expiresAtMs > clock)
            assertEquals("kr1.ordinary", service.token())
            assertTrue(fixture.accountRequests.all { it.url.endsWith("?rd=1") })
        } finally {
            service.close()
        }
    }

    @Test
    fun ordinaryRelayExtensionDoesNotExtendRemoteDesktop() = runTest {
        val vectors = loadTestResourceJson("rd-relay-vectors.json")
        val signed = checkNotNull(SignedRegionList.fromJson(vectors.obj("sponsors")))
        val keys = mapOf(signed.key to checkNotNull(vectors.str("regionKey")))
        val region = checkNotNull(RelayRegions.verify(signed, "https://main.example", keys, sponsors = true)).regions.single()
        clock = checkNotNull(vectors.long("now"))
        val expires = clock + hour
        val until = clock + 12 * hour
        val grant = jsonObj("token" to vectors.str("token"), "expiresAt" to expires, "validUntil" to until)
        val reply = jsonObj(
            "token" to "kr1.test", "expiresAt" to expires, "validUntil" to until,
            "nodeTokens" to jsonObj(region.id to grant),
        )
        val ordinary = account(reply, clock).relayToken("access")
        assertTrue(ordinary.nodeTokens.isEmpty())
        val held = account(reply, clock).relayToken("access", rd = true)
        assertNull(held.validUntilMs)
        assertNull(held.nodeTokens.getValue(region.id).validUntilMs)
        assertEquals(expires, held.expiresAtMs)
        assertEquals(expires, held.nodeTokens.getValue(region.id).expiresAtMs)
        val desktop = checkNotNull(region.rdGrant(held, clock))
        assertTrue(desktop.validForDial(expires - 1))
        assertFalse(desktop.validForDial(expires))
        assertNull(region.rdGrant(held, expires))
    }
}
