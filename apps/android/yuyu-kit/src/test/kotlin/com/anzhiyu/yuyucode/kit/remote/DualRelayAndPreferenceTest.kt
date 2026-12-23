package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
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
import com.anzhiyu.yuyucode.kit.model.HostAdminEvent
import com.anzhiyu.yuyucode.kit.model.HostDetails
import com.anzhiyu.yuyucode.kit.model.HostPairing
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.RelayReport
import com.anzhiyu.yuyucode.kit.model.RemoteAccessStatus
import java.io.File
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

class DualRelayAndPreferenceTest {

    @Test
    fun `HostRelay dual encode decode ownEndpoint officialURLs and isOwnReach`() {
        val pin = Base64Url.encode(ByteArray(32) { (it + 3).toByte() })
        val ownOrigin = "https://203.0.113.9:7443"
        val dualHostId = Relay.hostId(ByteArray(32) { 1 })
        val ownHostId = Relay.hostId(ByteArray(32) { 2 })
        val dual = HostRelay(
            id = dualHostId,
            urls = listOf("https://hk-1.yuyu-code-relay.anzhiyu.com", Relay.MAIN),
            own = OwnRelayEndpoint(url = ownOrigin, pin = pin),
        )

        assertFalse(dual.isOwn(Relay.MAIN))
        assertEquals(OwnRelayEndpoint(url = ownOrigin, pin = pin), dual.ownEndpoint(Relay.MAIN))
        assertEquals(listOf("https://hk-1.yuyu-code-relay.anzhiyu.com", Relay.MAIN), dual.officialUrls(Relay.MAIN))

        val encoded = Json.parseToJsonElement(ModelJson.encodeToString(HostRelay.serializer(), dual))
        val decoded = HostRelay.fromJson(encoded)
        assertEquals(dual, decoded)

        // Legacy own-only format (stored inside urls + pin) still maps cleanly via ownEndpoint.
        val legacyOwn = HostRelay(id = ownHostId, urls = listOf(ownOrigin), pin = pin)
        assertTrue(legacyOwn.isOwn(Relay.MAIN))
        assertEquals(OwnRelayEndpoint(url = ownOrigin, pin = pin), legacyOwn.ownEndpoint(Relay.MAIN))
        assertTrue(legacyOwn.officialUrls(Relay.MAIN).isEmpty())

        // Bare-IP official region carries a region tag so it must never be treated as own relay.
        assertFalse(Relay.isOwnReach("https://203.0.113.7:24443", "sh-1", Relay.MAIN))
        assertTrue(Relay.isOwnReach(ownOrigin, null, Relay.MAIN))
        assertFalse(Relay.isOwnReach(Relay.MAIN, null, Relay.MAIN))
    }

    @Test
    fun `RelayPreference and RelayOwnMessage parsing and normalization`() {
        assertEquals(RelayPreference.Automatic, RelayPreference.fromRawValue(null))
        assertEquals(RelayPreference.Automatic, RelayPreference.fromRawValue("auto"))
        assertEquals(RelayPreference.Official("hk-1"), RelayPreference.fromRawValue("official:hk-1"))
        assertEquals(RelayPreference.Official("sh-1"), RelayPreference.fromRawValue("sh-1"))
        assertEquals(
            RelayPreference.Own("https://relay.example.com"),
            RelayPreference.fromRawValue("own:https://relay.example.com/"),
        )
        assertEquals("own:https://relay.example.com", RelayPreference.Own("https://relay.example.com").rawValue)
        assertEquals("official:hk-1", RelayPreference.Official("hk-1").rawValue)

        val ownOrigin = "https://203.0.113.5:7443"
        val pin = Base64Url.encode(ByteArray(32) { 0x11 })
        val valid = RelayOwnMessage.fromJson(
            jsonObj(
                "type" to "relay.own",
                "own" to jsonObj("url" to ownOrigin, "pin" to pin, "rtt" to 19),
            ),
        )
        assertEquals(RelayOwnMessage(OwnRelayEndpoint(ownOrigin, pin), hostRtt = 19), valid)
        assertNull(
            RelayOwnMessage.fromJson(
                jsonObj("type" to "relay.own", "own" to jsonObj("url" to "$ownOrigin/", "pin" to pin, "rtt" to 19)),
            ),
        )

        val cleared = RelayOwnMessage.fromJson(jsonObj("type" to "relay.own", "own" to JsonNull))
        assertEquals(RelayOwnMessage(own = null, hostRtt = null), cleared)

        assertNull(RelayOwnMessage.fromJson(jsonObj("type" to "relay.own", "own" to jsonObj("url" to "ftp://bad"))))
    }

    @Test
    fun `HostAdminTypes decode independent dual relay state and connection when official is off`() {
        val statusJson = """
            {
              "state": "on",
              "hostName": "Dev Mac",
              "devices": [],
              "online": [],
              "plainTextKey": false,
              "service": true,
              "direct": {"state": "off"},
              "relay": {
                "state": "off",
                "own": {
                  "url": "https://own.example.com:7443",
                  "pinned": false,
                  "keyEnd": "9z9z",
                  "connection": {"state": "connected"}
                }
              }
            }
        """.trimIndent()
        val status = ModelJson.decodeFromString<RemoteAccessStatus>(statusJson)
        assertTrue(status.relay is RelayReport.Off)
        assertEquals("https://own.example.com:7443", status.ownRelay?.url)
        assertEquals("connected", status.ownRelay?.connection?.state)
        assertEquals("9z9z", status.ownRelayKeyEnd)

        val settingsJson = """
            {
              "enabled": true,
              "name": "Dev Mac",
              "direct": {"enabled": false, "port": 47821, "addresses": []},
              "terminal": true,
              "relay": true,
              "ownRelayEnabled": true,
              "relayChoice": "kettu",
              "ownRelay": {"url": "https://own.example.com:7443"}
            }
        """.trimIndent()
        val remote = ModelJson.decodeFromString<HostSettings.Remote>(settingsJson)
        assertTrue(remote.kettuRelayEnabled)
        assertTrue(remote.isOwnRelayEnabled)

        val details = ModelJson.decodeFromString<HostDetails>(
            """{"name":"Dev Mac","version":"0.2.0","system":"macOS","dualRelay":true}""",
        )
        assertEquals(true, details.dualRelay)

        val patch = HostSettingsPatch().ownRelayEnabled(true).relay(false)
        val patchObj = patch.json["remote"]!!.jsonObject
        assertEquals(JsonPrimitive(true), patchObj["ownRelayEnabled"])
        assertEquals(JsonPrimitive(false), patchObj["relay"])
    }

    @Test
    fun `HostAdminTypes decode direct web flag, relayRegions, available regions, and optional pairing confirm code`() {
        // Direct.web defaults to false on older hosts and decodes true on newer hosts.
        val legacyRemote = ModelJson.decodeFromString<HostSettings.Remote>(
            """
            {
              "enabled": true,
              "name": "Legacy Mac",
              "direct": {"enabled": true, "port": 47123, "addresses": []},
              "terminal": false,
              "relay": true
            }
            """.trimIndent(),
        )
        assertFalse(legacyRemote.direct.web)
        assertNull(legacyRemote.relayRegions)

        val modernRemote = ModelJson.decodeFromString<HostSettings.Remote>(
            """
            {
              "enabled": true,
              "name": "Modern Mac",
              "direct": {"enabled": true, "web": true, "port": 47123, "addresses": []},
              "terminal": true,
              "relay": true,
              "relayRegions": ["hk-1", "sg-1"]
            }
            """.trimIndent(),
        )
        assertTrue(modernRemote.direct.web)
        assertEquals(listOf("hk-1", "sg-1"), modernRemote.relayRegions)

        val manualPatch = HostSettingsPatch().relayRegions(listOf("hk-1"))
        assertEquals(
            listOf(JsonPrimitive("hk-1")),
            manualPatch.json["remote"]!!.jsonObject["relayRegions"]!!.jsonArray.toList(),
        )
        val autoPatch = HostSettingsPatch().relayRegions(null)
        assertEquals(JsonNull, autoPatch.json["remote"]!!.jsonObject["relayRegions"])

        // HostPairing.Confirm supports optional 6-digit verification code and stays compatible with legacy hosts.
        val withCodeEvent = HostAdminEvent.fromJson(
            Json.parseToJsonElement(
                """
                {
                  "type": "remote.pairing",
                  "event": {
                    "codeId": 7,
                    "pairing": {
                      "state": "confirm",
                      "code": "098632",
                      "device": {"name": "Pixel 9", "model": "Pixel", "kind": "android", "platform": "android 15"}
                    }
                  }
                }
                """.trimIndent(),
            ).jsonObject,
        )
        assertTrue(withCodeEvent is HostAdminEvent.Pairing)
        val confirmWithCode = (withCodeEvent as HostAdminEvent.Pairing).pairing as HostPairing.Confirm
        assertEquals("098632", confirmWithCode.code)
        assertEquals("Pixel 9", confirmWithCode.device.name)

        val legacyConfirm = HostPairing.fromJson(
            Json.parseToJsonElement(
                """
                {
                  "state": "confirm",
                  "device": {"name": "Pixel 9", "model": "Pixel", "kind": "android", "platform": "android 15"}
                }
                """.trimIndent(),
            ),
        ) as HostPairing.Confirm
        assertNull(legacyConfirm.code)

        val invalidCodeConfirm = HostPairing.fromJson(
            Json.parseToJsonElement(
                """
                {
                  "state": "confirm",
                  "code": "abc123",
                  "device": {"name": "Pixel 9", "model": "Pixel", "kind": "android", "platform": "android 15"}
                }
                """.trimIndent(),
            ),
        ) as HostPairing.Confirm
        assertNull(invalidCodeConfirm.code)

        // RemoteAccessStatus decodes relay.available entries and RTT for region selection.
        val statusWithAvailable = ModelJson.decodeFromString<RemoteAccessStatus>(
            """
            {
              "state": "on",
              "hostName": "Studio",
              "devices": [],
              "online": [],
              "relay": {
                "state": "on",
                "relays": [
                  {"id": "main", "url": "https://relay.kettu.sh", "connection": {"state": "connected"}, "rtt": 42}
                ],
                "available": [
                  {"id": "main", "url": "https://relay.kettu.sh", "connection": {"state": "connected"}, "rtt": 42},
                  {"id": "hk-1", "url": "https://hk-1.relay.kettu.sh", "name": "Hong Kong", "rtt": 18}
                ]
              }
            }
            """.trimIndent(),
        )
        val relayOn = statusWithAvailable.relay as RelayReport.On
        assertEquals(1, relayOn.relays.size)
        assertEquals(42, relayOn.relays.first().rtt)
        assertEquals(2, relayOn.available.size)
        assertEquals("hk-1", relayOn.available[1].id)
        assertEquals(18, relayOn.available[1].rtt)
        assertEquals("off", relayOn.available[1].connection.state)
    }

    @Test
    fun `RelayUse summarizes dual official and own relay combinations accurately`() {
        val ownOrigin = "https://own.example.com:7443"
        val mixed = RelayUse.summarize(
            isSignedIn = true,
            kettuRelayOn = true,
            hosts = listOf(
                RelayHostSnapshot(
                    state = ConnectionState.Online,
                    reach = HostReach.Relay("https://hk-1.relay.kettu.sh", "hk-1"),
                    ownRelay = ownOrigin,
                    usesKettuRelay = true,
                ),
                RelayHostSnapshot(
                    state = ConnectionState.Online,
                    reach = HostReach.Relay(ownOrigin, null),
                    ownRelay = ownOrigin,
                    usesKettuRelay = true,
                ),
            ),
        )
        assertEquals(
            RelayUse.Summary.Both(kettu = listOf("https://hk-1.relay.kettu.sh"), own = listOf(ownOrigin)),
            mixed.summary,
        )

        // When signed out with official off, an active own relay still shows under Own and ownRelays.
        val ownWhileSignedOut = RelayUse.summarize(
            isSignedIn = false,
            kettuRelayOn = false,
            hosts = listOf(
                RelayHostSnapshot(
                    state = ConnectionState.Online,
                    reach = HostReach.Relay(ownOrigin, null),
                    ownRelay = ownOrigin,
                    usesKettuRelay = false,
                ),
            ),
        )
        assertEquals(RelayUse.Summary.Own(listOf(ownOrigin)), ownWhileSignedOut.summary)
        assertEquals(listOf(OwnRelayStatus(ownOrigin, OwnRelayStatus.State.IN_USE)), ownWhileSignedOut.ownRelays)

        // Unreachable attribution honors usesKettuRelay so official-off own hosts never set kettuUnreachable.
        val ownOnlyUnreachable = RelayUse.summarize(
            isSignedIn = true,
            kettuRelayOn = true,
            hosts = listOf(
                RelayHostSnapshot(
                    state = ConnectionState.Offline(),
                    reach = HostReach.Missed(RelayProblem.UNREACHABLE),
                    ownRelay = ownOrigin,
                    usesKettuRelay = false,
                ),
            ),
        )
        assertFalse(ownOnlyUnreachable.kettuUnreachable)
        assertTrue(ownOnlyUnreachable.ownUnreachable)
        assertEquals(RelayUse.Summary.Unreachable, ownOnlyUnreachable.summary)
    }

    @Test
    fun `RelayRegionService probes own relays offline without leaking stats or tokens and honors RelayPreference`() = runBlocking {
        val dir = Files.createTempDirectory("kettu-dual-region-svc").toFile()
        val regionsFile = File(dir, "regions.json")
        try {
            val vectors = loadTestResourceJson("relay-vectors.json")
            val regionsObj = vectors.obj("regions")!!
            val testKey = regionsObj.obj("key")!!
            val testKeys = mapOf(testKey.str("id")!! to testKey.str("publicKey")!!)
            val main = regionsObj.str("main")!!
            val signed = SignedRegionList.fromJson(regionsObj.obj("signed"))!!
            val verified = RelayRegions.verify(signed, main, testKeys)!!
            val hkOrigin = verified.regionById("hk-1")!!.origin
            val shOrigin = verified.regionById("sh-1")!!.origin
            val ownOrigin = "https://203.0.113.55:7443"
            val ownPin = Base64Url.encode(ByteArray(32) { 0x42 })

            val probed = Collections.synchronizedList(mutableListOf<String>())
            val fetchedUrls = Collections.synchronizedList(mutableListOf<String>())
            val tokenCalls = AtomicInteger(0)

            val service = RelayRegionService(
                main = main,
                keys = testKeys,
                file = regionsFile,
                accessToken = {
                    tokenCalls.incrementAndGet()
                    "oauth_acc"
                },
                exchangeRelayToken = {
                    RelayToken(token = "relay_tok", expiresAtMs = System.currentTimeMillis() + 3_600_000L, nodeTokens = testNodeTokens)
                },
                fetcher = AccountHttpFetcher { req ->
                    fetchedUrls.add(req.url)
                    when {
                        req.url.endsWith(Relay.INFO_PATH) ->
                            AccountHttpResponse(200, """{"relay":"kettu","features":["relay-tokens","regions"]}""".toByteArray())
                        req.url.endsWith(Relay.REGIONS_PATH) ->
                            AccountHttpResponse(200, Json.encodeToString(JsonObject.serializer(), signed.toJson()).toByteArray())
                        else ->
                            AccountHttpResponse(204, ByteArray(0))
                    }
                },
                pinger = { ep ->
                    probed.add(ep.origin)
                    when (ep.origin) {
                        ownOrigin -> 25
                        hkOrigin -> 40
                        shOrigin -> 80
                        main -> 120
                        else -> 150
                    }
                },
            )
            try {
                // 1. Register own relay while active = false (signed out / official disabled).
                // Own relay must still probe on foreground measureAll without hitting official endpoints.
                service.setForeground(true)
                service.setActive(false)
                service.registerOwnRelays(listOf(OwnRelayEndpoint(url = ownOrigin, pin = ownPin)))
                service.measureAll()

                assertEquals(25, service.snapshot().ownRoundTrips[ownOrigin])
                assertEquals(0, tokenCalls.get())
                assertTrue(fetchedUrls.isEmpty())
                assertTrue(ownOrigin in probed)

                // 2. Enable official regions and wait for initial region sync + probing.
                service.setActive(true)
                kotlinx.coroutines.withTimeout(3_000L) {
                    while (service.snapshot().roundTrips[hkOrigin] == null) {
                        kotlinx.coroutines.delay(10)
                    }
                }
                service.measureAll()
                val snap = service.snapshot()
                assertEquals(40, snap.roundTrips[hkOrigin])
                assertEquals(25, snap.ownRoundTrips[ownOrigin])

                val hostId = Relay.hostId(ByteArray(32) { 7 })
                val chanRegionsJson = vectors.obj("channel")!!.obj("regions")!!.arr("valid")!![0]
                service.hostRegions(hostId, chanRegionsJson)
                service.hostOwnRelay(
                    hostId,
                    RelayOwnMessage(own = OwnRelayEndpoint(url = ownOrigin, pin = ownPin), hostRtt = 5),
                )
                val hostRelay = HostRelay(
                    id = hostId,
                    urls = listOf(main, shOrigin),
                    own = OwnRelayEndpoint(url = ownOrigin, pin = ownPin),
                )
                val officialOnlyHost = HostRelay(id = hostId, urls = listOf(main, shOrigin))
                // Automatic picks ownOrigin first when combined RTT (25+5=30) beats official regions,
                // and strips token on own endpoints while keeping tokens on official ones.
                val autoRanked = service.rankedEndpoints(hostId, hostRelay, includeOfficial = true)
                assertEquals(ownOrigin, autoRanked.first().origin)
                assertFalse(autoRanked.first().sendsToken)
                assertTrue(autoRanked.drop(1).all { it.sendsToken })

                // Selecting Official(sh-1) puts bare-IP shOrigin first and promotes sh-1 in preferMessage & matchesPreference.
                service.setPreference(RelayPreference.Official("sh-1"))
                val shRanked = service.rankedEndpoints(hostId, hostRelay, includeOfficial = true)
                assertEquals(shOrigin, shRanked.first().origin)
                assertTrue(shRanked.first().sendsToken)
                assertTrue(service.matchesPreference(HostReach.Relay(shOrigin, "sh-1"), hostRelay))
                assertFalse(service.matchesPreference(HostReach.Relay(hkOrigin, "hk-1"), hostRelay))
                val preferRegions = service.preferMessage()!!.arr("regions")!!.map { (it as JsonPrimitive).content }
                assertEquals("sh-1", preferRegions.first())

                // Selecting Own(ownOrigin) prioritizes own on configured host, while unconfigured host falls back to official.
                service.setPreference(RelayPreference.Own(ownOrigin))
                val ownRanked = service.rankedEndpoints(hostId, hostRelay, includeOfficial = true)
                assertEquals(ownOrigin, ownRanked.first().origin)
                assertTrue(service.matchesPreference(HostReach.Relay(ownOrigin, null), hostRelay))
                val fallbackRanked = service.rankedEndpoints(hostId, officialOnlyHost, includeOfficial = true)
                assertTrue(fallbackRanked.first().sendsToken)

                // If official is turned off locally, includeOfficial = false excludes all official endpoints.
                val ownOnly = service.rankedEndpoints(hostId, hostRelay, includeOfficial = false)
                assertEquals(listOf(RelayEndpoint(ownOrigin, ownPin, sendsToken = false, rttMs = 30)), ownOnly)
            } finally {
                service.close()
            }
        } finally {
            dir.deleteRecursively()
        }
    }
}
