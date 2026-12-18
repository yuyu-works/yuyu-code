package com.anzhiyu.yuyucode.kit.account

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.AccountAttachResult
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.accountAttach
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.remote.ACCOUNT_ATTACH_FEATURE
import com.anzhiyu.yuyucode.kit.remote.Welcome
import java.net.URI
import java.net.URLDecoder

class DaemonDelegationTest {

    @Test
    fun delegateDaemonParsesSuccessAndSendsExpectedBody() = runBlocking {
        var capturedPath: String? = null
        var capturedAuth: String? = null
        var capturedBody: JsonObject? = null
        val service = AccountService(
            baseUrl = "https://www.kettu.test",
            fetcher = { req ->
                capturedPath = URI(req.url).path
                capturedAuth = req.headers["Authorization"]
                capturedBody = Json.parseToJsonElement(req.body!!.toString(Charsets.UTF_8)).jsonObject
                AccountHttpResponse(
                    statusCode = 201,
                    body = """
                        {
                          "familyId": "fam-daemon-1",
                          "access_token": "at_1",
                          "token_type": "Bearer",
                          "expires_in": 3600,
                          "refresh_token": "rt_daemon_1",
                          "account": {
                            "id": "acc-1",
                            "email": "ada@example.com",
                            "name": "Ada",
                            "avatarUrl": "/api/v1/avatars/ada.webp"
                          },
                          "subscription": { "status": "active" }
                        }
                    """.trimIndent().toByteArray(Charsets.UTF_8),
                )
            },
        )

        val result = service.delegateDaemon(
            accessToken = "at_client",
            info = DaemonClientInfo(
                name = "prod-01",
                os = "Linux 6.8",
                arch = "x64",
                version = "0.1.42",
                user = "ubuntu",
            ),
            mode = DaemonDelegationMode.NEW,
        )

        assertEquals("/api/v1/me/clients/daemon", capturedPath)
        assertEquals("Bearer at_client", capturedAuth)
        assertEquals("new", capturedBody!!["mode"]!!.jsonPrimitive.content)
        val infoObj = capturedBody!!["client_info"]!!.jsonObject
        assertEquals("daemon", infoObj["kind"]!!.jsonPrimitive.content)
        assertEquals("prod-01", infoObj["name"]!!.jsonPrimitive.content)
        assertEquals("ubuntu", infoObj["user"]!!.jsonPrimitive.content)

        assertEquals("fam-daemon-1", result.familyId)
        assertEquals("at_1", result.accessToken)
        assertEquals("rt_daemon_1", result.refreshToken)
        assertEquals("acc-1", result.account.id)
        assertEquals("ada@example.com", result.account.email)
        assertEquals("Ada", result.account.name)
        assertEquals("/api/v1/avatars/ada.webp", result.account.avatarUrl)
        assertEquals("active", result.subscription)
    }

    @Test
    fun delegateDaemonParsesDeviceLimitError() = runBlocking {
        val service = AccountService(
            baseUrl = "https://www.kettu.test",
            fetcher = {
                AccountHttpResponse(
                    statusCode = 409,
                    body = """{"error":"device_limit","message":"Device limit reached","devices":5,"maxDevices":5}"""
                        .toByteArray(Charsets.UTF_8),
                )
            },
        )

        val ex = assertThrows(AccountServiceException::class.java) {
            runBlocking {
                service.delegateDaemon(
                    accessToken = "at_client",
                    info = DaemonClientInfo("box", "Linux", "arm64", "0.1.42"),
                    mode = DaemonDelegationMode.EXISTING,
                )
            }
        }
        assertEquals(409, ex.status)
        assertEquals("device_limit", ex.code)
        assertEquals(5, ex.devices)
        assertEquals(5, ex.maxDevices)
    }

    @Test
    fun revokeDaemonPostsKettuDaemonClientId() = runBlocking {
        var capturedPath: String? = null
        var capturedForm = emptyMap<String, String>()
        val service = AccountService(
            baseUrl = "https://www.kettu.test",
            fetcher = { req ->
                capturedPath = URI(req.url).path
                val raw = req.body!!.toString(Charsets.UTF_8)
                capturedForm = raw.split('&').associate { pair ->
                    val idx = pair.indexOf('=')
                    URLDecoder.decode(pair.substring(0, idx), "UTF-8") to
                        URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
                }
                AccountHttpResponse(statusCode = 200, body = ByteArray(0))
            },
        )

        service.revokeDaemon("rt_unused")

        assertEquals("/api/oauth/revoke", capturedPath)
        assertEquals("rt_unused", capturedForm["token"])
        assertEquals("refresh_token", capturedForm["token_type_hint"])
        assertEquals("kettu-daemon", capturedForm["client_id"])
    }

    @Test
    fun welcomeParsesDaemonMetadataAndDeviceId() {
        val json = Json.parseToJsonElement(
            """
            {
              "type": "welcome",
              "protocol": 3,
              "host": {
                "name": "prod-box",
                "platform": "linux",
                "version": "0.1.42"
              },
              "device": {
                "id": "dev-123",
                "name": "Pixel 9"
              },
              "features": ["$ACCOUNT_ATTACH_FEATURE"],
              "daemon": {
                "ownRelayOnly": false,
                "clientInfo": {
                  "kind": "daemon",
                  "name": "prod-box",
                  "os": "Linux 6.8",
                  "arch": "x64",
                  "version": "0.1.42",
                  "user": "deploy"
                }
              }
            }
            """.trimIndent(),
        ).jsonObject

        val welcome = Welcome.fromJson(json)
        assertNotNull(welcome)
        assertEquals("dev-123", welcome!!.deviceId)
        assertEquals("Pixel 9", welcome.deviceName)
        assertTrue(ACCOUNT_ATTACH_FEATURE in welcome.features)
        assertNull(welcome.account)
        val daemon = welcome.daemon
        assertNotNull(daemon)
        assertFalse(daemon!!.ownRelayOnly)
        assertEquals("prod-box", daemon.clientInfo.name)
        assertEquals("Linux 6.8", daemon.clientInfo.os)
        assertEquals("x64", daemon.clientInfo.arch)
        assertEquals("0.1.42", daemon.clientInfo.version)
        assertEquals("deploy", daemon.clientInfo.user)
    }

    @Test
    fun hostClientAccountAttachEncodesRequestAndParsesStatuses() = runBlocking {
        var lastMethod: String? = null
        var lastParams: JsonObject? = null
        var nextStatus = "attached"
        val channel = object : HostChannel {
            override val events: Flow<HostEvent> = emptyFlow()
            override suspend fun request(method: String, params: JsonObject): JsonElement? {
                lastMethod = method
                lastParams = params
                return buildJsonObject {
                    put("status", nextStatus)
                    put("accountId", "acc-1")
                    put("clientId", "fam-1")
                }
            }
        }
        val client = HostClient(channel)
        val delegated = DelegatedDaemon(
            familyId = "fam-1",
            accessToken = "at_1",
            refreshToken = "rt_1",
            accessExpiresAtMs = 1_800_000_000_000L,
            account = AccountProfile(id = "acc-1", email = "ada@example.com", name = "Ada", avatarUrl = null),
            subscription = "active",
        )

        val attached = client.accountAttach(delegated)
        assertEquals("account.attach", lastMethod)
        val paramsObj = lastParams!!
        assertEquals("rt_1", paramsObj["refreshToken"]!!.jsonPrimitive.content)
        assertEquals("active", paramsObj["subscription"]!!.jsonPrimitive.content)
        assertEquals("acc-1", paramsObj["account"]!!.jsonObject["id"]!!.jsonPrimitive.content)
        assertEquals(AccountAttachResult.Status.ATTACHED, attached.status)
        assertEquals("acc-1", attached.accountId)
        assertEquals("fam-1", attached.clientId)

        nextStatus = "other_account"
        val other = client.accountAttach(delegated)
        assertEquals(AccountAttachResult.Status.OTHER_ACCOUNT, other.status)
    }
}
