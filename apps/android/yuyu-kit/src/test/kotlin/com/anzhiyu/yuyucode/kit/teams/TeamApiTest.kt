package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamWriter
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource
import java.io.IOException
import java.time.Instant

class TeamApiTest {
    private val asked = ArrayList<AccountHttpRequest>()

    /** The tokens a sign-in gives, one after the other. None is left once they are used up. */
    private class SignIn(private val tokens: List<String>, override val isSignedIn: Boolean = true) : TeamSignIn {
        override val session = YuyuAccount.Session(0)
        val refused = ArrayList<String>()

        override suspend fun token(refused: String?): String? {
            refused?.let(this.refused::add)
            return tokens.getOrNull(this.refused.size)
        }
    }

    private fun api(signIn: TeamSignIn = SignIn(listOf("first", "second")), fetch: (AccountHttpRequest) -> AccountHttpResponse) =
        TeamApi("https://yuyu.example", AccountHttpFetcher { request -> asked.add(request); fetch(request) }, signIn)

    private fun answer(status: Int, body: String, headers: Map<String, String> = emptyMap()) =
        AccountHttpResponse(status, body.toByteArray(), headers)

    /** What came of asking for the teams. */
    private suspend fun failure(api: TeamApi): TeamCallException? = try {
        api.teams()
        null
    } catch (e: TeamCallException) {
        e
    }

    @Test
    fun `a refusal without the service's own reason says nothing about a team`() = runTest {
        val foreign = listOf(
            answer(404, "<html>Not Found</html>"),
            answer(403, ""),
            answer(404, "{}"),
            answer(404, """{"message":"no Route matched with those values"}"""),
            answer(404, """{"error":"Not Found"}"""),
            answer(403, """{"error":{"code":"forbidden"}}"""),
            answer(401, "<html>Sign in to this network</html>"),
            // A service in trouble does not know what is there.
            answer(502, """{"error":"bad_gateway"}"""),
            answer(503, """{"error":"not_found"}"""),
            answer(302, ""),
        )
        for (response in foreign) {
            val failure = failure(api { response })
            assertTrue(failure is TeamCallException.Unreachable, "HTTP ${response.statusCode} ${response.body.toString(Charsets.UTF_8)}: $failure")
        }
        assertTrue(failure(api { throw IOException("No network") }) is TeamCallException.Unreachable)
    }

    @Test
    fun `a refusal with a reason of its own is told apart`() = runTest {
        fun refusal(failure: TeamCallException?) = failure as TeamCallException.Refused

        assertTrue(refusal(failure(api { answer(404, """{"error":"not_found"}""") })).isNotThere)
        assertTrue(refusal(failure(api { answer(403, """{"error":"forbidden"}""") })).isNotThere)
        // These are about this phone or its sign-in, not about the team.
        assertFalse(refusal(failure(api { answer(403, """{"error":"device_not_allowed"}""") })).isNotThere)
        assertFalse(refusal(failure(api { answer(403, """{"error":"reauth_required"}""") })).isNotThere)
        assertFalse(refusal(failure(api { answer(409, """{"error":"not_initialized"}""") })).isNotThere)

        val limited = refusal(failure(api { answer(429, """{"error":"rate_limited"}""", mapOf("retry-after" to "7")) }))
        assertFalse(limited.isNotThere)
        assertEquals(7_000L, limited.retryAfterMs)
    }

    @Test
    fun `an answer that is not a list is not an empty list`() = runTest {
        for (body in listOf("<html>Welcome</html>", "", "[]", "{}", """{"teams":{}}""", """{"teams":[1]}""", """{"teams":[{"id":"../x"}]}""")) {
            assertTrue(failure(api { answer(200, body) }) is TeamCallException.Unreachable, body)
        }
        assertEquals(emptyList<TeamRow>(), api { answer(200, """{"teams":[]}""") }.teams())
        assertEquals(emptyList<TeamRow>(), api { answer(200, """{"teams":null}""") }.teams())
    }

    @Test
    fun `a token that is not taken is renewed once`() = runTest {
        val signIn = SignIn(listOf("first", "second"))
        val teams = api(signIn) { request ->
            if (request.headers["Authorization"] == "Bearer second") answer(200, """{"teams":[]}""") else answer(401, """{"error":"invalid_token"}""")
        }.teams()
        assertEquals(emptyList<TeamRow>(), teams)
        assertEquals(listOf("first"), signIn.refused)
        assertEquals(listOf("https://yuyu.example/api/v1/teams"), asked.map { it.url }.distinct())
        assertEquals(2, asked.size)
    }

    @Test
    fun `only the service itself or a missing sign-in asks for a new one`() = runTest {
        val refuse = { _: AccountHttpRequest -> answer(401, """{"error":"invalid_token"}""") }
        assertTrue(failure(api(fetch = refuse)) is TeamCallException.SignInNeeded)
        assertEquals(2, asked.size)

        // A renewal that did not come through on the way leaves the sign-in as it is.
        assertTrue(failure(api(SignIn(listOf("first")), refuse)) is TeamCallException.Unreachable)
        assertTrue(failure(api(SignIn(emptyList()), refuse)) is TeamCallException.Unreachable)
        assertTrue(failure(api(SignIn(emptyList(), isSignedIn = false), refuse)) is TeamCallException.SignInNeeded)
    }

    @Test
    fun `one odd name does not hide the other teams`() = runTest {
        val body = """{"teams":[
            {"id":"$TEAM","name":"\u0007\u202e","role":"owner"},
            {"id":"${TEAM.dropLast(1)}7","name":" Payments ","role":"member","restoreReplayMode":true}
        ]}"""
        assertEquals(
            listOf(TeamRow(TEAM, "", "owner", false), TeamRow("${TEAM.dropLast(1)}7", "Payments", "member", true)),
            api { answer(200, body) }.teams(),
        )
    }

    @Test
    fun `the service's own sample answers are read`() = runTest {
        val members = sample("members").members(TEAM)
        assertEquals(3, members.size)
        assertEquals("5a3c0000-0000-4000-8000-000000000003", members[0].accountId)
        assertFalse(members.any { it.isSuspended || it.isRemoved || it.name.isNullOrBlank() })

        val requests = sample("requests").deviceRequests(TEAM)
        assertEquals(2, requests.size)
        assertEquals(Instant.parse("2026-01-04T03:04:05.12Z").toEpochMilli(), requests[0].expiresAtMs)
        assertEquals(requests.map { it.requestId }, requests.map { TeamIds.text(TeamIdentity.verifyEnrollment(it.record).request) })

        val pending = sample("request_pending").request(TEAM, requests[1].requestId)
        assertEquals(DeviceRequestAnswer.PENDING, pending.status)
        assertEquals(requests[1].record, pending.record)
        val check = pending.checks.single()
        assertEquals("ffd5c4a7-3320-ec1f-bb50-dba76d9f7e94", check.deviceId)
        assertEquals("林晓", check.name)
        assertArrayEquals(ByteArray(16) { 0x51 }, check.nonce)
        assertFalse(check.isOver)
        assertNull(pending.revealed)

        val declined = sample("request_declined").request(TEAM, requests[1].requestId)
        assertEquals(DeviceRequestAnswer.DECLINED, declined.status)
        assertEquals("5a3c0000-0000-4000-8000-000000000003", declined.declinedBy)
        assertEquals("林晓", declined.declinedByName)
        assertEquals(DeviceRequestAnswer.APPROVED, sample("request_approved").request(TEAM, requests[0].requestId).status)
        val ended = TEAM.dropLast(2)
        assertEquals(DeviceRequestAnswer.WITHDRAWN, sample("request_withdrawn").request(TEAM, "${ended}10").status)
        assertEquals("expired", sample("request_expired").request(TEAM, "${ended}11").status)

        val devices = sample("devices").devices(TEAM)
        assertEquals("iPhone 15", devices.single { it.deviceId == "ae8ef8da-adaf-256b-9259-efda6607e2f4" }.model)
        assertNull(devices.single { it.deviceId == "ffd5c4a7-3320-ec1f-bb50-dba76d9f7e94" }.model)
    }

    @Test
    fun `all chain actions and a token retry share the login's request limit`() = runTest {
        val world = TeamWorld()
        val owner = Gear(Person("Lin Xiao"))
        val team = world.team("Payments", owner)
        val place = TeamPlace(team.id)
        val written = TeamWriter(team.records.state, null, owner.keys, world.now / 1000).changeKey()
        val login = SignIn(listOf("first", "second"))
        val api = TeamApi(TeamWorld.ORIGIN, AccountHttpFetcher { request ->
            asked.add(request)
            when {
                request.method == "GET" -> answer(200, """{"teams":[]}""")
                request.headers["Authorization"] == "Bearer first" -> answer(401, """{"error":"invalid_token"}""")
                else -> answer(200, "{}")
            }
        }, login, window = TeamRequestWindow { world.now })

        repeat(119) { api.teams() }
        // The last available request gets a 401. Renewing the token gives no extra write.
        for (action in TeamApi.ChainAction.entries) {
            val error = runCatching { api.forOneReading().append(place, written, action) }.exceptionOrNull()
            assertTrue(error is TeamCallException.Spent, "$action: $error")
        }
        assertEquals(listOf("first"), login.refused)
        assertEquals(120, asked.size)
        assertTrue(asked.last().url.endsWith("${place.path}/chain"))
        world.now += 60_000
        api.append(place, written, TeamApi.ChainAction.ROTATE)
        assertEquals(121, asked.size)
        assertEquals("Bearer second", asked.last().headers["Authorization"])
    }

    @ParameterizedTest
    @ValueSource(strings = ["", "<html>Too many requests</html>"])
    fun `a 429 without a service error limits only the project fetching its keys`(body: String) = runTest {
        val first = TeamPlace(TEAM, TEAM.dropLast(1) + "3")
        val other = TeamPlace(TEAM, TEAM.dropLast(1) + "4")
        val device = TEAM.dropLast(1) + "5"
        var now = 100_000L
        val api = TeamApi(TeamWorld.ORIGIN, AccountHttpFetcher { request ->
            asked.add(request)
            if (asked.size == 1) answer(429, body, mapOf("Retry-After" to "90"))
            else answer(200, """{"envelopes":[]}""")
        }, SignIn(listOf("first")), window = TeamRequestWindow { now })

        val limited = refusal { api.envelopes(first, device, 1) }
        assertEquals(429, limited.status)
        assertEquals(90_000L, limited.retryAfterMs)
        assertTrue(asked.single().url.endsWith("${first.path}/devices/$device/envelopes/from/1"))
        val manual = api.forOneReading()
        assertTrue(manual.envelopes(other, device, 1).envelopes.isEmpty())
        now += 89_000
        assertEquals(1_000L, refusal { manual.envelopes(first, device, 2) }.retryAfterMs)
        assertEquals(2, asked.size)
        now += 1_000
        assertTrue(manual.envelopes(first, device, 2).envelopes.isEmpty())
        assertEquals(3, asked.size)
    }

    @Test
    fun `a device request limit follows the team and operation across manual readings`() = runTest {
        val other = TEAM.dropLast(1) + "3"
        val signIn = SignIn(listOf("first"))
        var now = 100_000L
        val api = TeamApi("https://yuyu.example", AccountHttpFetcher { request ->
            asked.add(request)
            when {
                asked.size == 1 -> TeamWorld.tooMany(90)
                request.url.endsWith("/leave/preview") -> answer(200, """{"projects":[],"scopeToken":"scope"}""")
                request.url.endsWith("/envelopes") -> answer(200, """{"stored":0}""")
                request.method == "GET" -> answer(200, """{"requests":[]}""")
                else -> answer(200, """{"expiresAt":"2026-01-04T03:04:05.12Z"}""")
            }
        }, signIn, window = TeamRequestWindow { now })
        val record = SignedRecord(byteArrayOf(1), ByteArray(64))
        assertEquals(429, refusal { api.ask(TEAM, record, null) }.status)
        val manual = api.forOneReading()
        for (id in listOf(TEAM, other)) {
            manual.previewLeave(id).discard()
            manual.handOver(TeamPlace(id), TEAM, emptyList(), signIn.session)
            assertTrue(manual.deviceRequests(id).isEmpty())
        }
        manual.ask(other, record, null)
        now += 89_000
        assertEquals(1_000L, refusal { manual.ask(TEAM, record, null) }.retryAfterMs)
        assertEquals(8, asked.size)
        now += 1_000
        manual.ask(TEAM, record, null)
        assertEquals(9, asked.size)
    }

    @Test
    fun `a request to be let in is filed and taken back as the service expects it`() = runTest {
        val filed = samples().getValue("request_create")
        val sent = filed.getValue("body").jsonObject

        val record = SignedRecord(TeamBytes.decode(sent.text("body"))!!, TeamBytes.decode(sent.text("signature"))!!)
        val expiresAtMs = sample("request_create").ask(TEAM, record, sent.text("deviceModel"))
        assertEquals(Instant.parse("2026-01-04T03:04:05.12Z").toEpochMilli(), expiresAtMs)
        // The phone does not say what its user calls it.
        assertEquals(sent - "deviceName", sentLast())

        val id = filed.getValue("response").jsonObject.text("requestId")
        sample("request_withdraw").withdraw(TEAM, "${TEAM.dropLast(2)}10")
        val approved = refusal { sample("request_withdraw_approved").withdraw(TEAM, id) }
        assertEquals(TeamCallException.CONFLICT, approved.code)
        assertFalse(approved.isNotThere)
        val limited = refusal { sample("request_create_too_many").ask(TEAM, record, null) }
        assertEquals(429, limited.status)
        assertEquals(1_800_000L, limited.retryAfterMs)
    }

    @Test
    fun `an invitation is read as the service gives it`() = runTest {
        val sent = samples().getValue("invite_preview").getValue("body").jsonObject
        val invited = sample("invite_preview").invitation(sent.text("token"))
        assertEquals(sent.toMap(), sentLast())
        assertEquals("${TEAM.dropLast(1)}1", invited.instance)
        assertEquals(TEAM to "Team", invited.team to invited.name)
        assertEquals("${TEAM.dropLast(1)}3" to "林晓", invited.inviter to invited.inviterName)
        assertTrue(invited.isOpen)
        assertNull(invited.project)
        assertEquals(Instant.parse("2026-01-04T03:04:05.12Z").toEpochMilli(), invited.expiresAtMs)
    }

    @Test
    fun `a device is shut out as the service expects it`() = runTest {
        suspend fun shutOut(name: String) = sample(name).shutOut(TEAM, samples().getValue(name).text("path").substringAfterLast('/'))

        shutOut("revoke_last_device_confirmed")
        val wanted = samples().getValue("revoke_last_device_confirmed").getValue("headers").jsonObject.mapValues { it.value.jsonPrimitive.content }
        assertEquals(wanted, asked.last().headers - setOf("Accept", "Authorization"))
        assertNull(asked.last().body)
        val old = refusal { shutOut("revoke_needs_login") }
        assertEquals(TeamCallException.REAUTH_REQUIRED, old.code)
        assertFalse(old.isNotThere)
        assertEquals(TeamCallException.OWNER_DEVICE, refusal { shutOut("revoke_owner_device") }.code)
    }

    /** Answers one sample, as long as what was asked is what the sample asks. */
    private fun sample(name: String) = api { request ->
        val fields = samples().getValue(name)
        assertEquals("https://yuyu.example" + fields.text("path"), request.url)
        assertEquals(fields.text("method"), request.method)
        answer(fields.text("status").toInt(), fields.getValue("response").toString())
    }

    private fun sentLast(): Map<String, JsonElement> =
        Json.parseToJsonElement(asked.last().body!!.toString(Charsets.UTF_8)).jsonObject.toMap()

    private suspend fun refusal(call: suspend () -> Unit): TeamCallException.Refused = try {
        call()
        throw AssertionError("It was not refused")
    } catch (e: TeamCallException.Refused) {
        e
    }

    /** What the service itself answers, by name. All platforms have the same file. */
    private fun samples(): Map<String, JsonObject> =
        javaClass.getResource("/team-mobile.json")!!.readText().let(Json::parseToJsonElement)
            .jsonObject.getValue("samples").jsonArray.map { it.jsonObject }.associateBy { it.text("name") }

    private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content

    @Test
    fun `a team preview and confirmation post only the agreed fields under one login`() = runTest {
        val token = " example/+== "
        val service = api { request ->
            assertEquals("POST", request.method)
            assertEquals("Bearer first", request.headers["Authorization"])
            when {
                request.url.endsWith("/api/v1/teams/$TEAM/leave/preview") -> {
                    assertEquals("{}", request.body!!.decodeToString())
                    answer(200, """{"scopeToken":"$token","projects":[]}""")
                }
                request.url.endsWith("/api/v1/teams/$TEAM/leave/confirm") -> {
                    assertEquals(setOf("scopeToken"), sentLast().keys)
                    assertTrue(sentLast().getValue("scopeToken").jsonPrimitive.content == token)
                    answer(200, """{"accountId":"$TEAM","status":"removed"}""")
                }
                else -> error("Unexpected team request")
            }
        }
        val question = service.previewLeave(TEAM)
        assertTrue(question.projects.isEmpty())
        val scope = checkNotNull(question.scope)
        assertFalse(scope.toString().contains(token))
        service.confirmLeave(TEAM, TEAM, scope) { }
        assertEquals(2, asked.size)
    }

    @Test
    fun `an incomplete or inconsistent team preview never becomes an empty scope`() = runTest {
        val row = """{"id":"$TEAM","code":"P","role":"member","memberCount":1,"willEmpty":true}"""
        val token = "synthetic_scope"
        val invalid = listOf(
            """{"scopeToken":"$token"}""",
            """{"scopeToken":"$token","projects":null}""",
            """{"projects":[]}""",
            """{"projects":[],"scopeToken":" "}""",
            """{"projects":[],"scopeToken":42}""",
        ) + listOf(
            "$row,$row", row.replace(TEAM, "../other"), row.replace("member\"", "owner\""),
            row.replace("\"P\"", "\"\""), row.replace(":1", ":0"), row.replace(":1", ":2"),
            row.replace(":1", ":\"1\""), row.replace("true", "\"true\""), row.replace(",\"willEmpty\":true", ""),
        ).map { """{"scopeToken":"$token","projects":[$it]}""" }
        for (body in invalid) {
            val service = api { answer(200, body) }
            val failure = runCatching { service.previewLeave(TEAM) }.exceptionOrNull()
            assertTrue(failure is TeamCallException.Unreachable)
            assertFalse(failure.toString().contains(token))
        }
    }

    @Test
    fun `an echoed scope token never appears in the rejection`() = runTest {
        val marker = "synthetic_echo"
        val service = api { request ->
            if (request.url.endsWith("/preview")) answer(200, """{"scopeToken":"$marker","projects":[]}""")
            else answer(409, """{"error":"$marker"}""")
        }
        val scope = checkNotNull(service.previewLeave(TEAM).scope)
        val failure = runCatching { service.confirmLeave(TEAM, TEAM, scope) { } }.exceptionOrNull()
        assertTrue(failure is TeamCallException.Unreachable)
        assertFalse(failure.toString().contains(marker))
    }

    @Test
    fun `a login replaced while getting access cannot submit a previous preview`() = runTest {
        val signIn = object : TeamSignIn {
            override val isSignedIn = true
            override var session = YuyuAccount.Session(0)
            override suspend fun token(refused: String?): String {
                if (asked.isNotEmpty()) session = YuyuAccount.Session(1)
                return "synthetic"
            }
        }
        val service = api(signIn) { answer(200, """{"scopeToken":"example","projects":[]}""") }
        val scope = checkNotNull(service.previewLeave(TEAM).scope)
        val failure = runCatching { service.confirmLeave(TEAM, TEAM, scope) { } }.exceptionOrNull()
        assertEquals(TeamTrouble.CHANGED, (failure as TeamTroubleException).trouble)
        assertEquals(1, asked.size)
        scope.discard()
    }

    @Test
    fun `an id that is no id never becomes part of an address`() {
        for (id in listOf("", "../../me", TEAM.uppercase(), "$TEAM/devices", TEAM.replace("-", ""))) {
            assertFalse(TeamIds.isCanonical(id), id)
            assertTrue(runCatching { TeamPlace(id) }.isFailure, id)
        }
        assertEquals(TEAM, TeamIds.text(TeamIds.bytes(TEAM)))
    }

    private companion object {
        const val TEAM = "5a3c0000-0000-4000-8000-000000000002"
    }
}
