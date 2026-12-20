package com.anzhiyu.yuyucode.kit.remote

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
            jsonObj("url" to fixture.dedicated), jsonObj("rd" to false),
        )) assertEquals(ordinary, regions(entry, duplicate).single())
        val large = 9_007_199_254_740_991L
        val valid = JsonObject(entry + ("rd" to JsonObject(marker + jsonObj("generation" to large))))
        assertEquals(large, regions(valid).single().rd?.generation)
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
    fun withdrawalReplayAndConflictDisableOnlyTheDedicatedRoute() = runBlocking {
        for (change in listOf<RdTestCatalog.() -> Unit>(
            { marked = false }, { includeSponsors = false }, { wrongContext = true }, { serial-- }, { status = 503 },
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
