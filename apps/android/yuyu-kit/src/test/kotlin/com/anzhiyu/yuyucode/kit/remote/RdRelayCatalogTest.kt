package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

class RdRelayCatalogTest {
    private val vectors = loadTestResourceJson("rd-relay-vectors.json")
    private val now = vectors.long("now")!!
    private val id = vectors.str("regionId")!!
    private val fixture = RdTestCatalog("reader", { now })
    private val service = fixture.service

    @Test
    fun sharedSignedCatalogAndScopedCredential() {
        val signed = SignedRegionList.fromJson(vectors.obj("sponsors"))!!
        val keys = mapOf(signed.key to vectors.str("regionKey")!!)
        assertNull(RelayRegions.verify(signed, fixture.main, keys))
        val corrupted = signed.copy(payload = signed.payload + "A")
        assertNull(RelayRegions.verify(corrupted, fixture.main, keys, sponsors = true))
        val region = RelayRegions.verify(signed, fixture.main, keys, sponsors = true)!!.regions.single()
        assertEquals(id, region.id)
        assertEquals(RdRelayMarker(7, 35443, 3), region.rd)
        assertEquals(RelayGroup.COMMUNITY, region.group)
        val token = vectors.str("token")!!
        fun grant(value: String, expiry: Long = now + 3_600_000L): RdRelayGrant? {
            val held = RelayToken("never-forward", expiry, nodeTokens = mapOf(id to RelayToken.NodeToken(value, expiry)))
            return region.rdGrant(held, now)
        }
        val approved = checkNotNull(grant(token))
        assertEquals(vectors.str("a"), approved.account)
        assertEquals(vectors.str("f"), approved.family)
        assertEquals(fixture.dedicated, approved.url)
        assertTrue(approved.validForDial(now))
        assertFalse(approved.validForDial(approved.expiresAtMs))
        assertNull(grant(token, approved.expiresAtMs - 1L))
        val payload = Base64Url.decode(token.split('.')[1])!!.decodeToString()
        val claims = Json.parseToJsonElement(payload) as JsonObject
        for (bad in listOf(
            "access", "kr1." + token.removePrefix("kr2."), vectors.str("ordinary")!!, token + "=", token.dropLast(2),
        )) assertNull(grant(bad))
        for (patch in listOf(
            jsonObj("rd" to 8), jsonObj("n" to "other"), jsonObj("rd" to "7"), jsonObj("i" to now - 1),
            jsonObj("i" to now + 300_001L), jsonObj("f" to "wrong"), jsonObj("a" to "wrong"), jsonObj("k" to ""),
        )) assertNull(grant(fixture.makeToken("kr2", JsonObject(claims + patch))))
    }

    @Test
    fun sharedMultiNodeVectorBindsEachTokenToItsOwnSignedRoute() {
        val signed = SignedRegionList.fromJson(vectors.obj("multiSponsors"))!!
        val keys = mapOf(signed.key to vectors.str("regionKey")!!)
        assertNull(RelayRegions.verify(signed, fixture.main, keys))
        val regions = RelayRegions.verify(signed, fixture.main, keys, sponsors = true)!!.regions
        assertEquals(listOf(65, 8), regions.map { it.rd?.load })
        val first = regions.first()
        val second = regions.last()
        assertEquals(second, regions.rankedRdRegions { 20 }.first())
        assertEquals(first, regions.rankedRdRegions { if (it == first.origin) 20 else 150 }.first())
        assertEquals(first, regions.rankedRdRegions { if (it == first.origin) 300 else null }.first())
        val expiry = now + 3_600_000L
        val one = RelayToken.NodeToken(vectors.str("token")!!, expiry)
        val two = RelayToken.NodeToken(vectors.str("secondToken")!!, expiry)
        val held = RelayToken("never-forward", expiry, nodeTokens = mapOf(first.id to one, second.id to two))
        assertEquals(one.token, first.rdGrant(held, now)?.token)
        assertEquals(two.token, second.rdGrant(held, now)?.token)
        val crossed = held.copy(nodeTokens = mapOf(first.id to two, second.id to one))
        assertTrue(regions.all { it.rdGrant(crossed, now) == null })
    }

    @Test
    fun markerValidationUsesRawEntriesWithoutChangingOrdinaryRouting() {
        val entry = fixture.entry()
        val marker = entry.obj("rd")!!
        fun regions(vararg entries: JsonObject, sponsors: Boolean = true): List<ListedRegion> =
            RelayRegions.parseList(
                jsonObj("v" to 1, "issuedAt" to now, "serial" to 1, "regions" to JsonArray(entries.toList())),
                fixture.main, sponsors,
            )!!.regions
        val ordinary = regions(entry).single().copy(rd = null)
        for (patch in listOf(
            jsonObj("v" to 2), jsonObj("v" to "1"), jsonObj("generation" to 0),
            jsonObj("generation" to 7.5), jsonObj("generation" to "7"), jsonObj("generation" to 9_007_199_254_740_992L),
            jsonObj("port" to 34443), jsonObj("port" to 1023), jsonObj("port" to 65536), jsonObj("port" to "35443"),
            jsonObj("load" to -1), jsonObj("load" to 101), jsonObj("load" to 7.5), jsonObj("load" to "7"),
            jsonObj("maxStreams" to 0), jsonObj("maxStreams" to 2147483648L), jsonObj("webOrigin" to "https://web.example"),
        )) {
            val bad = JsonObject(entry + ("rd" to JsonObject(marker + patch)))
            assertEquals(ordinary, regions(bad).single(), patch.toString())
        }
        for (key in marker.keys) {
            assertEquals(ordinary, regions(JsonObject(entry + ("rd" to JsonObject(marker - key)))).single())
        }
        assertEquals(ordinary, regions(JsonObject(entry - "rd")).single())
        assertNull(regions(JsonObject(entry - "operator")).single().rd)
        assertNull(regions(JsonObject(entry - "group")).single().rd)
        assertNull(regions(JsonObject(entry + jsonObj("state" to "probe"))).single().rd)
        assertNull(regions(JsonObject(entry + jsonObj("group" to "official"))).single().rd)
        assertNull(regions(JsonObject(entry - "operator"), sponsors = false).single().rd)
        assertTrue(regions(JsonObject(entry - "pin")).isEmpty())
        for (duplicate in listOf(
            entry, jsonObj("id" to fixture.id), jsonObj("url" to fixture.ordinary),
            jsonObj("url" to fixture.dedicated),
        )) assertEquals(ordinary, regions(entry, duplicate).single())
        val second = fixture.secondEntry(100)
        assertEquals(2, regions(entry, second).count { it.rd != null })
        assertEquals(1, regions(entry, fixture.secondEntry(101)).count { it.rd != null })
        assertNotNull(regions(entry, jsonObj("rd" to false)).single().rd)
        val sharedDedicated = JsonObject(second + jsonObj("url" to "https://192.0.2.4:34444"))
        val clashesWithOrdinary = JsonObject(second + jsonObj("url" to fixture.dedicated))
        for (conflict in listOf(sharedDedicated, clashesWithOrdinary)) {
            val parsed = regions(entry, conflict)
            assertEquals(2, parsed.size)
            assertTrue(parsed.none { it.rd != null })
        }
        val large = 9_007_199_254_740_991L
        val valid = JsonObject(entry + ("rd" to JsonObject(marker + jsonObj("generation" to large))))
        assertEquals(large, regions(valid).single().rd?.generation)
    }

    @Test
    fun signedLoadAndMeasuredLatencyRankOnlyCurrentGrants() = runBlocking {
        fixture.secondLoad = 0
        fixture.ping = { if (it == fixture.ordinary) 10 else 51 }
        service.setActive(true)
        // No samples. The second node appears first in the payload, but a tie breaks by ID.
        assertEquals(fixture.id, service.rdGrant()?.id)
        fixture.load = 1
        assertEquals(fixture.secondId, service.rdGrant()?.id)
        service.setForeground(true)
        withTimeout(5_000L) {
            while (service.snapshot().roundTrips.size < 2) delay(5L)
        }
        fixture.load = 20
        assertEquals(fixture.id, service.rdGrant()?.id)
        fixture.penalty = 2
        val preferred = checkNotNull(service.rdGrant())
        assertEquals(fixture.secondId, preferred.id)
        assertEquals(fixture.secondDedicated, preferred.url)
        assertEquals(fixture.secondToken, preferred.token)
        assertEquals(4, preferred.maxStreams)
        val snapshot = service.snapshot()
        assertEquals(preferred.id, snapshot.rdRegionId)
        assertEquals(listOf(fixture.secondId, fixture.id), snapshot.rdRegionIds)
        fixture.secondPenalty = 1
        assertEquals(fixture.id, service.rdGrant()?.id)
        assertEquals(listOf(fixture.id, fixture.secondId), service.snapshot().rdRegionIds)
        service.close()
    }

    @Test
    fun prefersAnEligibleNodeOnlyForNewPictures() = runBlocking {
        fixture.secondLoad = 50
        service.setActive(true)
        val fastest = checkNotNull(service.rdGrant())
        service.setPreference(RelayPreference.Official(fixture.secondId))
        val chosen = checkNotNull(service.rdGrant())
        assertEquals(fixture.secondId, chosen.id)
        assertEquals(fastest.id, service.rdGrant(last = RdNodeRef(fastest))?.id)
        assertEquals(fastest.id, service.rdGrant(fastest)?.id)
        assertEquals(fastest.id, service.snapshot().rdRegionIds.first())
        service.setPreference(RelayPreference.Official("missing"))
        assertEquals(fastest.id, service.rdGrant()?.id)
        service.setPreference(RelayPreference.Automatic)
        assertEquals(fastest.id, service.rdGrant()?.id)
        service.setPreference(RelayPreference.Official(fixture.id))
        fixture.marked = false
        fixture.serial++
        assertEquals(fixture.secondId, service.rdGrant()?.id)
        service.close()
    }

    @Test
    fun reorderingAndWithdrawalDoNotTransferAuthorization() = runBlocking {
        var clock = now
        val cloud = RdTestCatalog("reader", { clock })
        cloud.secondLoad = 50
        val service = cloud.service
        service.setActive(true)
        val first = checkNotNull(service.rdGrant())
        assertEquals(cloud.id, first.id)
        cloud.load = 100
        val second = checkNotNull(service.rdGrant())
        assertEquals(cloud.secondId, second.id)
        assertTrue(service.isRdGrantCurrent(first))
        service.setPreference(RelayPreference.Official(second.id))
        clock += 60_000L
        val renewed = checkNotNull(service.renewRdGrant(first))
        assertTrue(first.sameRoute(renewed))
        assertEquals(cloud.nodeToken, renewed.token)
        assertTrue(service.isRdGrantCurrent(second))
        cloud.marked = false
        cloud.serial++
        assertEquals(second.id, service.rdGrant()?.id)
        assertFalse(service.isRdGrantCurrent(first))
        assertNull(service.renewRdGrant(renewed))
        assertTrue(service.isRdGrantCurrent(second))
        cloud.marked = true
        cloud.serial++
        assertFalse(first.sameRoute(checkNotNull(service.renewRdGrant(second, rejected = true))))
        assertFalse(service.isRdGrantCurrent(first))
        service.close()
    }

    @Test
    fun forwardedUpdatesOnlyNarrowExistingAuthorizationsAndCannotReuseTheValidator() = runBlocking {
        fixture.secondLoad = 50
        service.setActive(true)
        val first = checkNotNull(service.rdGrant())
        fixture.load = 100
        val second = checkNotNull(service.rdGrant())
        assertNotEquals(first.id, second.id)
        suspend fun forward() {
            fixture.serial++
            service.hostSponsors("host", jsonObj(
                "type" to "relay.sponsors", "list" to fixture.sponsors().toJson(), "regions" to JsonArray(emptyList()),
            ))
        }
        fixture.marked = false
        fixture.secondLoad = 75
        forward()
        assertFalse(service.isRdGrantCurrent(first))
        assertTrue(service.isRdGrantCurrent(second))
        fixture.marked = true
        fixture.load = 0
        forward()
        assertFalse(service.isRdGrantCurrent(first))
        assertTrue(service.isRdGrantCurrent(second))
        assertEquals(listOf(second.id), service.snapshot().rdRegionIds)
        fixture.status = 304
        assertNull(service.rdGrant())
        assertNull(fixture.requests.last().headers["If-None-Match"])
        assertFalse(service.isRdGrantCurrent(second))
        service.close()
    }

    @Test
    fun swappedNodeTokensEvenWithIdenticalGenerationsAreRejected() = runBlocking {
        fixture.secondLoad = 10
        fixture.swapped = true
        service.setActive(true)
        assertNull(service.rdGrant())
        assertNull(service.snapshot().rdRegionId)
        assertEquals(0, fixture.accessFallbacks.get())
        service.close()
    }

    @Test
    fun officialConflictRejectsOnlyTheAffectedSponsor() = runBlocking {
        fixture.secondLoad = 100
        fixture.official = JsonArray(listOf(JsonObject(fixture.entry() - "operator" - "rd" +
            jsonObj("id" to "official", "url" to fixture.dedicated))))
        service.setActive(true)
        val second = checkNotNull(service.rdGrant())
        assertEquals(fixture.secondId, second.id)
        assertEquals(listOf(second.id), service.snapshot().rdRegionIds)
        assertEquals(fixture.secondToken, second.token)
        assertEquals(2, service.snapshot().regions.count { it.isSponsor })
        service.close()
    }

    @Test
    fun validSecondGrantWinsOverUnscopedFirstToken() = runBlocking {
        fixture.secondLoad = 100
        fixture.includeGrant = false
        service.setActive(true)
        val second = checkNotNull(service.rdGrant())
        assertEquals(fixture.secondToken, second.token)
        assertEquals(fixture.secondId, second.id)
        assertEquals(fixture.secondDedicated, second.url)
        assertEquals(listOf(second.id), service.snapshot().rdRegionIds)
        service.close()
    }

    @Test
    fun settingsCanShowTheNodeBeforeAnyViewerStarts() = runBlocking {
        service.setActive(true)
        service.setForeground(true)
        withTimeout(5_000L) {
            while (service.snapshot().rdRegionId != fixture.id) delay(5L)
        }
        assertTrue(fixture.requests.all { it.headers["Authorization"] == "Bearer " + fixture.mainToken })
        assertEquals("https://account.example/api/v1/relay/token?rd=1", fixture.accountRequests.single().url)
        service.close()
    }

    @Test
    fun revalidatesEveryDialAndUsesOnlyTheCurrentLoginsStrongValidator() = runBlocking {
        service.setActive(true)
        val first = checkNotNull(service.rdGrant())
        assertEquals(fixture.nodeToken, first.token)
        assertEquals(fixture.dedicated, first.url)
        assertEquals(fixture.pin, first.pin)
        assertEquals(fixture.id, service.snapshot().rdRegionId)
        assertFalse(fixture.requests.single().headers.containsKey("If-None-Match"))
        assertEquals("Bearer " + fixture.mainToken, fixture.requests.single().headers["Authorization"])
        assertEquals("Bearer account-access", fixture.accountRequests.single().headers["Authorization"])
        assertEquals("POST", fixture.accountRequests.single().method)
        assertEquals(0, fixture.accessFallbacks.get())
        fixture.status = 304
        assertTrue(first.sameRoute(checkNotNull(service.rdGrant())))
        assertEquals(fixture.tag, fixture.requests[1].headers["If-None-Match"])
        fixture.tag = "\"new\""
        assertNull(service.rdGrant())
        assertFalse(service.isRdGrantCurrent(first))
        fixture.status = 200
        assertNotNull(service.rdGrant())
        fixture.account = "someone-else"
        service.setActive(true)
        fixture.status = 304
        assertNull(service.rdGrant())
        assertNull(fixture.requests.last().headers["If-None-Match"])
        assertNull(service.snapshot().rdRegionId)
        fixture.status = 200
        fixture.tag = "*"
        val next = checkNotNull(service.rdGrant())
        assertFalse(first.sameRoute(next))
        fixture.status = 304
        assertNull(service.rdGrant())
        assertNull(fixture.requests.last().headers["If-None-Match"])
        service.close()
    }

    @Test
    fun wrongLoginAndInFlightAccountSwitchCannotAuthorize() = runBlocking {
        fixture.tokenAccount = "other"
        service.setActive(true)
        assertNull(service.rdGrant())
        assertTrue(fixture.requests.isEmpty())
        fixture.tokenAccount = null
        fixture.session++
        service.setActive(true)
        val started = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        fixture.beforeReply = {
            started.complete(Unit)
            resume.await()
        }
        val request = async { service.rdGrant() }
        withTimeout(5_000L) { started.await() }
        fixture.session++
        service.setActive(true)
        resume.complete(Unit)
        assertNull(request.await())
        assertNull(service.snapshot().rdRegionId)
        fixture.status = 304
        assertNull(service.rdGrant())
        assertNull(fixture.requests.last().headers["If-None-Match"])
        service.close()
    }

    @Test
    fun noAuthorizationFromDiskOrHostForwarding(@TempDir dir: File) = runBlocking {
        val file = File(dir, "regions.json")
        val first = RdTestCatalog(fixture.account, { now }, file)
        first.service.setActive(true)
        assertNotNull(first.service.rdGrant())
        first.service.close()
        val cold = RdTestCatalog(fixture.account, { now }, file)
        cold.service.setActive(true)
        assertTrue(cold.service.snapshot().regions.any { it.id == cold.id })
        assertNull(cold.service.snapshot().rdRegionId)
        val message = jsonObj(
            "type" to "relay.sponsors", "list" to cold.sponsors().toJson(),
            "regions" to JsonArray(listOf(jsonObj("id" to cold.id, "rtt" to 7))),
        )
        cold.service.hostSponsors("host", message)
        cold.status = 304
        assertNull(cold.service.rdGrant())
        assertNull(cold.requests.last().headers["If-None-Match"])
        cold.status = 503
        assertNull(cold.service.rdGrant())
        assertNull(cold.service.snapshot().rdRegionId)
        cold.service.close()
    }

    @Test
    fun transientCatalogFailureKeepsOnlyExistingViewersUntilExpiry() = runBlocking {
        for (status in listOf(0, 429, 500, 503)) {
            var clock = now
            val cloud = RdTestCatalog(fixture.account, { clock })
            val service = cloud.service
            try {
                service.setActive(true)
                val grant = checkNotNull(service.rdGrant())
                if (status == 0) cloud.beforeReply = { throw java.io.IOException("offline") }
                else cloud.status = status
                assertNull(service.rdGrant())
                assertTrue(service.isRdGrantCurrent(grant))
                assertNull(service.rdGrant(grant))
                assertNull(service.renewRdGrant(grant))
                assertNull(service.renewRdGrant(grant, rejected = true))
                clock = grant.expiresAtMs - 1
                assertTrue(service.isRdGrantCurrent(grant))
                clock++
                assertFalse(service.isRdGrantCurrent(grant))
            } finally {
                service.close()
            }
        }
    }

    @Test
    fun foregroundExchangeFailureKeepsExistingViewerUntilExpiry() = runBlocking {
        for (failure in listOf<() -> AccountHttpResponse>(
            { AccountHttpResponse(503, byteArrayOf()) },
            { throw java.net.SocketTimeoutException() },
            { throw java.io.IOException("offline") },
        )) {
            var clock = now
            val cloud = RdTestCatalog("reader", { clock })
            val service = cloud.service
            try {
                service.setActive(true)
                val grant = checkNotNull(service.rdGrant())
                clock = grant.expiresAtMs - 20_000L
                cloud.exchangeFailure = failure
                cloud.status = 503
                // The foreground tick waits for the exchange before reading the catalog.
                val requested = CompletableDeferred<Unit>()
                cloud.beforeReply = { requested.complete(Unit) }
                service.setForeground(true)
                withTimeout(5_000L) { requested.await() }
                assertEquals(2, cloud.accountRequests.size)
                assertTrue(service.isRdGrantCurrent(grant))
                assertNull(service.rdGrant())
                clock = grant.expiresAtMs - 1
                assertTrue(service.isRdGrantCurrent(grant))
                clock++
                assertFalse(service.isRdGrantCurrent(grant))
            } finally {
                service.close()
            }
        }
    }

    @Test
    fun refusedRelayTokenEndsViewerEvenWhenExchangeFails() = runBlocking {
        service.setActive(true)
        val grant = checkNotNull(service.rdGrant())
        fixture.exchangeFailure = { AccountHttpResponse(503, byteArrayOf()) }
        service.token(refused = fixture.mainToken)
        assertFalse(service.isRdGrantCurrent(grant))
        service.close()
    }

    @Test
    fun signedRecoveryCanResumeOrWithdrawAfterAnOutage() = runBlocking {
        val cloud = RdTestCatalog(fixture.account, { now })
        val service = cloud.service
        try {
            service.setActive(true)
            val grant = checkNotNull(service.rdGrant())
            cloud.status = 503
            assertNull(service.rdGrant())
            cloud.status = 304
            assertTrue(grant.sameRoute(checkNotNull(service.rdGrant())))
            cloud.status = 429
            assertNull(service.rdGrant())
            assertTrue(service.isRdGrantCurrent(grant))
            cloud.status = 200
            cloud.marked = false
            assertNull(service.rdGrant())
            assertFalse(service.isRdGrantCurrent(grant))
        } finally {
            service.close()
        }
    }

    @Test
    fun withdrawalReplayAndConflictDisableOnlyTheDedicatedRoute() = runBlocking {
        for (change in listOf<RdTestCatalog.() -> Unit>(
            { marked = false }, { includeSponsors = false }, { wrongContext = true }, { serial-- }, { status = 403 },
            { official = JsonArray(listOf(JsonObject(entry() - "operator" - "rd" + jsonObj("url" to dedicated)))) },
        )) {
            val cloud = RdTestCatalog(fixture.account, { now })
            cloud.service.setActive(true)
            val grant = checkNotNull(cloud.service.rdGrant())
            cloud.change()
            assertNull(cloud.service.rdGrant())
            assertFalse(cloud.service.isRdGrantCurrent(grant))
            val snapshot = cloud.service.snapshot()
            assertNull(snapshot.rdRegionId)
            assertTrue(snapshot.regions.any { it.id == cloud.id && it.origin == cloud.ordinary })
            cloud.service.close()
        }
    }

    @Test
    fun scopesRefreshesToTheNodeAndLoginAndCoalescesRejections() = runBlocking {
        var clock = now
        val cloud = RdTestCatalog("reader", { clock })
        cloud.service.setActive(true)
        val grant = checkNotNull(cloud.service.rdGrant())
        clock += 1_000L
        val results = List(5) { async { cloud.service.renewRdGrant(grant, rejected = true) } }.awaitAll()
        val updated = checkNotNull(results.first())
        assertTrue(results.all { it?.token == updated.token })
        assertNotEquals(grant.token, updated.token)
        assertTrue(cloud.service.isRdGrantCurrent(grant))
        assertNull(cloud.service.renewRdGrant(updated, rejected = true))
        assertEquals(2, cloud.exchanges.get())
        clock += 60_000L
        val renewed = checkNotNull(cloud.service.renewRdGrant(updated))
        assertTrue(renewed.expiresAtMs > updated.expiresAtMs)
        assertEquals(3, cloud.exchanges.get())
        clock += 60_000L
        cloud.nodeFamily = "c".repeat(32)
        assertNull(cloud.service.renewRdGrant(renewed))
        assertFalse(cloud.service.isRdGrantCurrent(renewed))
        cloud.service.close()
    }

    @Test
    fun unscopedOrdinaryCredentialsNeverGetUpgradedLocally() = runBlocking {
        fixture.includeGrant = false
        service.setActive(true)
        repeat(3) { assertNull(service.rdGrant()) }
        assertEquals(2, fixture.exchanges.get())
        val endpoint = service.snapshot().regions.single().endpoint
        assertEquals(fixture.nodeToken, service.authorized(listOf(endpoint)).single().token)
        assertEquals(0, fixture.accessFallbacks.get())
        service.close()
    }

    @Test
    fun policyLoginAndRouteChangesImmediatelyInvalidateOldGrants() = runBlocking {
        service.setActive(true)
        val host = HostRelay("h", listOf(fixture.main))
        assertTrue(service.allowsRdRelay("host", host))
        assertFalse(service.allowsRdRelay("host", host.copy(groups = emptyList())))
        assertFalse(service.allowsRdRelay("host", host.copy(groups = listOf(RelayGroup.OFFICIAL))))
        assertFalse(service.allowsRdRelay("host", host.copy(urls = listOf("https://own.example"))))
        val initial = checkNotNull(service.rdGrant())
        service.setOfficialOnly(true)
        assertFalse(service.allowsRdRelay("host", host))
        assertFalse(service.isRdGrantCurrent(initial))
        assertNull(service.rdGrant())
        service.setOfficialOnly(false)
        val enabled = checkNotNull(service.rdGrant())
        assertFalse(initial.sameRoute(enabled))
        fixture.pin = Base64Url.encode(ByteArray(32) { 11 })
        val moved = checkNotNull(service.rdGrant())
        assertFalse(service.isRdGrantCurrent(enabled))
        fixture.generation++
        val rotated = checkNotNull(service.rdGrant())
        assertFalse(service.isRdGrantCurrent(moved))
        assertEquals(fixture.generation, rotated.generation)
        service.setActive(false)
        assertFalse(service.isRdGrantCurrent(rotated))
        assertNull(service.rdGrant())
        service.close()
    }
}
