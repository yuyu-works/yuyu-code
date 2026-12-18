package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.answerDiscovery
import com.anzhiyu.yuyucode.kit.client.pendingDiscovery
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.push.PushContent
import com.anzhiyu.yuyucode.kit.push.PushNotice
import com.anzhiyu.yuyucode.kit.push.PushPresentation
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.Discovery
import com.anzhiyu.yuyucode.kit.remote.DiscoveryTranscript
import com.anzhiyu.yuyucode.kit.remote.PairGroup
import com.anzhiyu.yuyucode.kit.remote.Relay

class DiscoveryApprovalProtocolTest {

    private fun parseObj(raw: String) = YuyuJson.parseToJsonElement(raw).jsonObject

    @Test
    fun `parses remote discovery confirm event with transcript and multi-host group`() {
        val groupId = Base64Url.encode(ByteArray(16) { (it + 1).toByte() })
        val hostA = "hylpivr464gluj5jwr4j6axvdd"
        val hostB = "jq2agnvu3wbvci2zadjsfe5mmv"
        val hash = "bmTJkXXGFUOyg9mR_f9KHtOr2FBwaWqPF9kz2kg2g2g"
        val hostNonce = "AxkU7s25JcV5SGyYx-79tUAySE49-GlD2n_GxR5D0Eg"
        val deviceNonce = "8HZ2RsELbrYAh8fiMSbrQ-pZv4eRQIvBzkJWJ-LOwlc"

        val eventJson = parseObj(
            """
            {
              "type": "remote.discovery",
              "event": {
                "requestId": 4,
                "request": {
                  "state": "confirm",
                  "device": {
                    "name": "Pixel 9 Pro",
                    "model": "Pixel 9 Pro",
                    "kind": "android",
                    "platform": "android 15",
                    "known": true
                  },
                  "code": "123456",
                  "startedAt": 1700000000000,
                  "expiresAt": 1700000120000,
                  "deviceConfirmed": true,
                  "transcript": {
                    "hash": "$hash",
                    "hostNonce": "$hostNonce",
                    "deviceNonce": "$deviceNonce"
                  },
                  "group": {
                    "id": "$groupId",
                    "hosts": ["$hostA", "$hostB"]
                  }
                }
              }
            }
            """.trimIndent(),
        )

        val admin = HostAdminEvent.fromJson(eventJson)
        assertTrue(admin is HostAdminEvent.Discovery)
        val req = (admin as HostAdminEvent.Discovery).event
        assertEquals(4, req.requestId)
        val confirm = req.confirm
        assertNotNull(confirm)
        confirm!!
        assertEquals("Pixel 9 Pro", confirm.device.name)
        assertEquals("Pixel 9 Pro", confirm.device.model)
        assertEquals("android", confirm.device.kind)
        assertEquals("android 15", confirm.device.platform)
        assertTrue(confirm.device.known)
        assertEquals("123456", confirm.code)
        assertEquals(1700000000000.0, confirm.startedAt)
        assertEquals(1700000120000.0, confirm.expiresAt)
        assertTrue(confirm.deviceConfirmed)
        assertNotNull(confirm.transcript)
        assertTrue(confirm.transcript!!.isWhole)
        assertEquals(PairGroup(groupId, listOf(hostA, hostB)), confirm.group)
    }

    @Test
    fun `parses remote discovery closed events and rejects malformed payloads`() {
        val addedElsewhere = HostAdminEvent.fromJson(
            parseObj(
                """
                {
                  "type": "remote.discovery",
                  "event": {
                    "requestId": 2,
                    "request": {
                      "state": "closed",
                      "reason": "added",
                      "answeredOn": "iPhone 17 Pro"
                    }
                  }
                }
                """.trimIndent(),
            ),
        )
        assertEquals(
            HostAdminEvent.Discovery(
                DiscoveryRequestEvent(
                    requestId = 2,
                    state = DiscoveryRequestEvent.State.Closed(reason = "added", answeredOn = "iPhone 17 Pro"),
                ),
            ),
            addedElsewhere,
        )

        val expired = HostAdminEvent.fromJson(
            parseObj(
                """
                {
                  "type": "remote.discovery",
                  "event": {
                    "requestId": 3,
                    "request": {
                      "state": "closed",
                      "reason": "expired",
                      "answeredOn": ""
                    }
                  }
                }
                """.trimIndent(),
            ),
        )
        assertEquals(
            HostAdminEvent.Discovery(
                DiscoveryRequestEvent(
                    requestId = 3,
                    state = DiscoveryRequestEvent.State.Closed(reason = "expired", answeredOn = null),
                ),
            ),
            expired,
        )

        // Reject invalid requestId (0) and non-6-digit code.
        assertNull(
            DiscoveryRequestEvent.fromJson(
                parseObj("""{ "requestId": 0, "request": { "state": "closed", "reason": "expired" } }"""),
            ),
        )
        assertNull(
            DiscoveryRequestEvent.fromJson(
                parseObj(
                    """
                    {
                      "requestId": 1,
                      "request": {
                        "state": "confirm",
                        "device": { "name": "Phone", "kind": "android" },
                        "code": "12345a",
                        "startedAt": 1000,
                        "expiresAt": 2000
                      }
                    }
                    """.trimIndent(),
                ),
            ),
        )
    }

    @Test
    fun `parses remote deviceJoined host admin event`() {
        val event = HostAdminEvent.fromJson(
            parseObj(
                """
                {
                  "type": "remote.deviceJoined",
                  "device": {
                    "id": "dev-99",
                    "name": "Galaxy S25",
                    "platform": "android 15"
                  },
                  "via": "account"
                }
                """.trimIndent(),
            ),
        )
        assertEquals(
            HostAdminEvent.DeviceJoined(
                JoinedDevice(
                    id = "dev-99",
                    name = "Galaxy S25",
                    platform = "android 15",
                    via = JoinedVia.ACCOUNT,
                ),
            ),
            event,
        )
    }

    @Test
    fun `Discovery groupCode matches cross-platform test vectors and PairGroup validation`() {
        // Cross-platform vectors from KettuAI/Kettu pair-code-vectors.json
        val t1 = DiscoveryTranscript(
            handshakeHash = Base64Url.decode("bmTJkXXGFUOyg9mR_f9KHtOr2FBwaWqPF9kz2kg2g2g")!!,
            hostNonce = Base64Url.decode("AxkU7s25JcV5SGyYx-79tUAySE49-GlD2n_GxR5D0Eg")!!,
            deviceNonce = Base64Url.decode("8HZ2RsELbrYAh8fiMSbrQ-pZv4eRQIvBzkJWJ-LOwlc")!!,
        )
        val t2 = DiscoveryTranscript(
            handshakeHash = Base64Url.decode("VxflBq38JQGuM5xfb5QpMxhlNIq1oQEpvkn7DDsUg4c")!!,
            hostNonce = Base64Url.decode("nCU1N9gru8a1cIJimWTE_DV7wv5qFJTejIBK1ZozkkU")!!,
            deviceNonce = Base64Url.decode("yLtILc_-eL9P7Gv2PpUgSpIXKZ9S0IzOYfw7koyGMxo")!!,
        )
        val twoHostParts = listOf(
            "hylpivr464gluj5jwr4j6axvdd" to t1,
            "jq2agnvu3wbvci2zadjsfe5mmv" to t2,
        )
        assertEquals("764749", Discovery.groupCode(twoHostParts))
        assertNotEquals("764749", Discovery.groupCode(twoHostParts.reversed()))

        val threeHostParts = listOf(
            "oc5cdhsnrg7ijahqbc5bczs2wy" to DiscoveryTranscript(
                handshakeHash = Base64Url.decode("EhOh2w8O36w0CFCX6XAp5mJlEh4OmHVsTc1cw_uq9CM")!!,
                hostNonce = Base64Url.decode("5DGUGbCMCc1FZUKqK2qXHW_RB6Sl809h9ft6DhKDYaU")!!,
                deviceNonce = Base64Url.decode("dZwJgWYazQZOoCRrmPBloFe5h6LKiFOpMBp3WtBSRJM")!!,
            ),
            "udqhjgp6dk7kcgy75aeo5zswyw" to DiscoveryTranscript(
                handshakeHash = Base64Url.decode("Men03mDQoBLLTZ0mduyxoCZ1srsZZ3hQJVG3HcYkBSY")!!,
                hostNonce = Base64Url.decode("hqtyrrDkBoB8saJ4Qk7xrj-P2ic0td4zVshG7UfzIw8")!!,
                deviceNonce = Base64Url.decode("8LWy2yN_pZCvCa0RuTzMfYybNtIxCs_mcVKux_RjPjY")!!,
            ),
            "yuh7g2lgwsmhpr7alkvrpyxsne" to DiscoveryTranscript(
                handshakeHash = Base64Url.decode("gMhPm1yD0GYh735BcgsBEEktX44y6WbcGsLkl_Yuu_M")!!,
                hostNonce = Base64Url.decode("lEmTVnpFluGjiK91pt1NQCBeQaM-yB4DHmfUecRJb6E")!!,
                deviceNonce = Base64Url.decode("7mLn8tzICfEkb4H9IZBvv5WWqlRUaFHLYgvbLQAlTPU")!!,
            ),
        )
        assertEquals("270357", Discovery.groupCode(threeHostParts))

        // Invalid or empty parts return null.
        assertNull(Discovery.groupCode(emptyList()))
        assertNull(
            Discovery.groupCode(
                listOf("hylpivr464gluj5jwr4j6axvdd" to DiscoveryTranscript(ByteArray(31), ByteArray(32), ByteArray(32))),
            ),
        )

        // PairGroup validation rules.
        val validId = Base64Url.encode(ByteArray(16) { 0x2a })
        val a = "hylpivr464gluj5jwr4j6axvdd"
        val b = "jq2agnvu3wbvci2zadjsfe5mmv"
        assertNotNull(PairGroup.validate(validId, listOf(a, b)))
        assertNull(PairGroup.validate(validId, listOf(a)))
        assertNull(PairGroup.validate(validId, listOf(b, a)))
        assertNull(PairGroup.validate(validId, listOf(a, a)))
        assertNull(PairGroup.validate(validId, listOf(a, "INVALID")))
        assertNull(PairGroup.validate(Base64Url.encode(ByteArray(15)), listOf(a, b)))
    }

    @Test
    fun `HostClient pendingDiscovery and answerDiscovery follow protocol contract`() = runTest {
        val pendingJson =
            """
            {
              "requestId": 7,
              "request": {
                "state": "confirm",
                "device": {
                  "name": "iPad Pro",
                  "model": "iPad Pro",
                  "kind": "ios",
                  "platform": "iOS 26.1",
                  "known": false
                },
                "code": "654321",
                "startedAt": 1700000000000,
                "expiresAt": 1700000120000,
                "deviceConfirmed": false
              }
            }
            """.trimIndent()

        val channel = FixtureChannel()
            .respondJson("remote.pendingDiscovery", pendingJson)
            .respond("remote.answerDiscovery", JsonNull)
        val client = HostClient(channel)

        val pending = client.pendingDiscovery()
        assertNotNull(pending)
        assertEquals("remote.pendingDiscovery", channel.lastRequest?.method)
        assertEquals(7, pending!!.requestId)
        assertEquals("654321", pending.confirm?.code)
        assertFalse(pending.confirm!!.deviceConfirmed)

        // Null result means no pending request.
        channel.respondOk("remote.pendingDiscovery")
        assertNull(client.pendingDiscovery())

        // answerDiscovery returning null means the answer counted (true).
        val counted = client.answerDiscovery(requestId = 7, add = true, name = "My iPad")
        assertTrue(counted)
        val recorded = channel.lastRequest!!
        assertEquals("remote.answerDiscovery", recorded.method)
        assertEquals(7, recorded.params.int("requestId"))
        assertEquals(true, recorded.params.bool("add"))
        assertEquals("My iPad", recorded.params.str("name"))

        // answerDiscovery returning "gone" returns false.
        channel.respond("remote.answerDiscovery", JsonPrimitive("gone"))
        val gone = client.answerDiscovery(requestId = 7, add = false, name = "")
        assertFalse(gone)
        assertEquals(false, channel.lastRequest?.params?.bool("add"))
        assertEquals("", channel.lastRequest?.params?.str("name"))
    }

    @Test
    fun `PushContent parses desktop device-request payload with numeric requestId`() {
        val hostId = Relay.hostId(ByteArray(32) { 0x42 })
        val payload = jsonObj(
            "v" to 1,
            "host" to hostId,
            "hostName" to "Studio",
            "at" to 1762560000000L,
            "tag" to "device-request",
            "title" to "iPhone wants to connect to Studio",
            "body" to "Open Kettu to confirm or decline",
            "kind" to "device-request",
            "requestId" to 12,
        )

        val parsed = PushContent.fromJson(payload)
        assertNotNull(parsed)
        parsed!!
        assertEquals(PushContent.Kind.DiscoveryRequest(requestId = "12"), parsed.kind)

        val presentation = PushPresentation.from(parsed)
        assertNotNull(presentation)
        assertEquals(PushNotice.Kind.DISCOVERY_REQUEST, presentation!!.notice.kind)
        assertEquals("12", presentation.notice.requestId)
        assertEquals(hostId, presentation.notice.host)
        assertEquals(presentation.notice, PushNotice.fromUserInfo(presentation.notice.toUserInfo()))
    }
}
