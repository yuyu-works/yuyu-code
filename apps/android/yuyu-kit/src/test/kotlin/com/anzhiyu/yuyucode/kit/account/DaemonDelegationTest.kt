package com.anzhiyu.yuyucode.kit.account

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.AccountAttachResult
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.accountAttach
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.ACCOUNT_ATTACH_FEATURE
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.remote.Welcome
import java.io.IOException
import java.net.URI
import java.net.URLDecoder
import java.util.TreeMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import org.junit.jupiter.api.Assertions.fail

class DaemonDelegationTest {

    private val family = "00000000-0000-4000-8000-000000000001"
    private val ticket = "T".repeat(43)
    private val token = "ycr_" + "R".repeat(43)
    private val host = "a".repeat(32)
    private val root = "/api/v1/me/clients/daemon"
    private val prepare = "$root/prepare"
    private val handoff = "$root/handoff"
    private val prepared = """{"familyId":"$family","ticket":"$ticket","account":{"id":"owner","email":"a@example.invalid","name":"Ada","avatarUrl":"/avatar"},"subscription":{"status":"active"}}"""
    private val delivered = """{"refresh_token":"$token"}"""

    private fun reply(body: String, status: Int = 200) = AccountHttpResponse(status, body.toByteArray())
    private fun info(id: String? = host) = DaemonClientInfo("Studio", "Linux", "arm64", "1", "user").apply {
        verifiedHostId = id
    }

    private inner class Fixture(val secrets: SecretStore = MemorySecretStore()) {
        val paths = mutableListOf<String>()
        val requests = mutableListOf<JsonObject>()
        val authorizations = mutableListOf<String?>()
        var now = 0L
        @Volatile var refreshes = 0
        var refreshDelayMs = 0L
        var refreshError: AccountHttpResponse? = null
        var respond: suspend (String, JsonObject) -> AccountHttpResponse = { path, _ ->
            when (path) {
                prepare -> reply(prepared)
                handoff -> reply(delivered)
                else -> reply("{}", 404)
            }
        }

        fun account(owner: String = "owner", base: String = "https://account.invalid"): YuyuAccount {
            val store = AccountStore(secrets)
            store.write(AccountStore.Stored("local", SignedInAccount(AccountProfile(owner, "a@example.invalid"), "none")))
            val service = AccountService(baseUrl = base, nowMs = { now }, fetcher = { request ->
                val path = URI(request.url).path
                if (path == "/api/oauth/token") {
                    if (refreshDelayMs > 0L) delay(refreshDelayMs)
                    refreshes++
                    refreshError ?: reply("""{"access_token":"local-$refreshes","refresh_token":"local","expires_in":61}""")
                } else {
                    paths += path
                    val body = if (request.contentType == "application/json") {
                        Json.parseToJsonElement(request.body!!.decodeToString()).jsonObject
                    } else buildJsonObject {}
                    requests += body
                    authorizations += request.headers["Authorization"]
                    respond(path, body)
                }
            })
            return YuyuAccount(service, store, AccountClientInfo("Phone", "Android", "arm64", "1"), nowMs = { now })
        }

        fun requestId(index: Int): String =
            requests[index].getValue("client_info").jsonObject.getValue("device_id").jsonPrimitive.content
    }

    private val revoked = """{"error":"device_conflict","reason":"request_revoked"}"""

    @Test
    fun conflictCannotBeRetriedByAnUnreviewedChannelOrRestart() = runBlocking {
        for (body in listOf(revoked, """{"error":"device_conflict"}""")) {
            val f = Fixture()
            val account = f.account()
            f.respond = { _, _ -> reply(body, 409) }
            assertTrue(runCatching { account.delegateDaemon(info()) }.isFailure)
            assertEquals(listOf(prepare), f.paths)
            for (client in listOf(account, f.account())) {
                val failure = runCatching {
                    client.delegateDaemon(info(), DaemonDelegationMode.EXISTING)
                }.exceptionOrNull() as AccountServiceException
                assertEquals(409, failure.status)
                assertEquals(if (body == revoked) "request_revoked" else null, failure.reason)
            }
            assertEquals(listOf(prepare), f.paths)
            assertEquals(1, f.refreshes)
        }
    }

    private suspend fun YuyuAccount.reviewed(target: String = host) =
        delegateDaemon(info(target), approval = checkNotNull(reviewDaemon(target)))

    @Test
    fun onlyAnExactPrepareRevocationCanReplaceTheRequest() = runBlocking {
        for ((body, status) in listOf(
            revoked to 409,
            revoked to 403,
            """{"error":"device_conflict"}""" to 409,
            """{"error":"device_conflict","detail":{"reason":"request_revoked"}}""" to 409,
            """{"error":"device_conflict","reason":"other"}""" to 409,
            """{"error":"other","reason":"request_revoked"}""" to 409,
            """{"error":"device_limit"}""" to 403,
        )) {
            val f = Fixture()
            val client = f.account()
            val normal = f.respond
            val prompts = mutableListOf<DaemonReapproval>()
            f.respond = { path, params ->
                if (f.paths.size == 1) reply(body, status) else normal(path, params)
            }
            val rotated = body == revoked && status == 409
            val result = runCatching {
                client.delegateDaemon(info(), approval = client.reviewDaemon(host), reapprove = { prompts += it; true })
            }
            assertEquals(rotated, result.isSuccess)
            assertEquals(if (rotated) listOf(DaemonReapproval.REVOKED) else emptyList(), prompts)
            if (!rotated) client.reviewed()
            assertEquals(listOf(prepare, prepare, handoff), f.paths)
            assertEquals(rotated, f.requestId(0) != f.requestId(1))
        }
    }

    @Test
    fun confirmationMustFollowTheReplyAndCanBeUsedOnlyOnce() = runBlocking {
        val f = Fixture()
        val client = f.account()
        val early = checkNotNull(client.reviewDaemon(host))
        lateinit var queued: DaemonApproval
        f.respond = { _, _ ->
            queued = checkNotNull(client.reviewDaemon(host))
            reply(revoked, 409)
        }
        assertTrue(runCatching { client.delegateDaemon(info()) }.isFailure)
        for (tap in listOf(early, queued)) {
            assertTrue(runCatching { client.delegateDaemon(info(), approval = tap) }.isFailure)
        }
        val tap = checkNotNull(client.reviewDaemon(host))
        assertTrue(runCatching { client.delegateDaemon(info()) }.isFailure)
        assertEquals(listOf(prepare), f.paths)
        f.respond = { path, _ -> reply(if (path == prepare) prepared else delivered) }
        client.delegateDaemon(info(), approval = tap)
        assertTrue(runCatching { client.delegateDaemon(info(), approval = tap) }.isFailure)
        assertEquals(listOf(prepare, prepare, handoff), f.paths)
        assertEquals(f.requestId(0), f.requestId(1))
    }

    @Test
    fun replacementIsDurableBeforePostAndBearerRetryCannotRotateTwice() = runBlocking {
        val f = Fixture()
        val client = f.account()
        val stale = checkNotNull(client.reviewDaemon(host))
        f.respond = { _, _ ->
            when (f.paths.size) {
                1 -> reply(revoked, 409)
                2 -> reply("""{"error":"unauthorized"}""", 401)
                else -> throw IOException("lost")
            }
        }
        var prompts = 0
        assertTrue(runCatching {
            client.delegateDaemon(info(), approval = client.reviewDaemon(host), reapprove = { prompts++; true })
        }.isFailure)
        assertEquals(1, prompts)
        assertEquals(listOf(prepare, prepare, prepare), f.paths)
        assertNotEquals(f.requestId(0), f.requestId(1))
        assertEquals(f.requestId(1), f.requestId(2))
        assertTrue(runCatching { client.delegateDaemon(info(), approval = stale) }.isFailure)
        val reopened = f.account()
        assertTrue(runCatching { reopened.delegateDaemon(info()) }.isFailure)
        assertEquals(3, f.paths.size)
        f.respond = { path, _ -> reply(if (path == prepare) prepared else delivered) }
        reopened.reviewed()
        assertEquals(f.requestId(1), f.requestId(3))
        assertEquals(listOf(prepare, prepare, prepare, prepare, handoff), f.paths)
    }

    @Test
    fun restartNeedsAnAuthenticatedRecheckOfThePersistedNonce() = runBlocking {
        val f = Fixture()
        f.respond = { _, _ -> reply(revoked, 409) }
        assertTrue(runCatching { f.account().reviewed() }.isFailure)
        val reopened = f.account()
        assertTrue(runCatching { reopened.reviewed() }.isFailure)
        assertEquals(f.requestId(0), f.requestId(1))
        f.respond = { path, _ -> reply(if (path == prepare) prepared else delivered) }
        reopened.reviewed()
        assertEquals(f.requestId(1), f.requestId(2))
    }

    @Test
    fun lostDeliveryOrRevokedHandoffCannotProveARevokedPrepare() = runBlocking {
        for (lost in listOf(false, true)) {
            val f = Fixture()
            val client = f.account()
            f.respond = { path, _ ->
                if (path == prepare) reply(prepared) else if (lost) throw IOException("lost") else reply(revoked, 409)
            }
            assertTrue(runCatching { client.reviewed() }.isFailure)
            f.now += 600_000
            f.respond = { _, _ -> reply("""{"error":"device_conflict"}""", 409) }
            assertTrue(runCatching { client.reviewed() }.isFailure)
            assertEquals(f.requestId(0), f.requestId(2))
            assertEquals(listOf(prepare, handoff, prepare), f.paths)
        }
    }

    @Test
    fun proofAndTapCannotCrossLoginServiceOrVerifiedHost() = runBlocking {
        val f = Fixture()
        val client = f.account()
        f.respond = { _, _ -> reply(revoked, 409) }
        assertTrue(runCatching { client.reviewed() }.isFailure)
        val other = f.account(base = "https://other.invalid")
        val otherUser = f.account("other")
        for (target in listOf(other, otherUser)) {
            val tap = checkNotNull(client.reviewDaemon(host))
            assertTrue(runCatching { target.delegateDaemon(info(), approval = tap) }.isFailure)
        }
        val wrongTarget = checkNotNull(client.reviewDaemon(host))
        assertTrue(runCatching { client.delegateDaemon(info("b".repeat(32)), approval = wrongTarget) }.isFailure)
        val stale = checkNotNull(client.reviewDaemon(host))
        assertEquals(listOf(prepare), f.paths)
        for (user in listOf("other", "owner")) {
            client.signOut()
            f.respond = { path, _ ->
                check(path == "/api/v1/me")
                reply("""{"account":{"id":"$user","email":"a@example.invalid"},"subscription":{"status":"none"},"plan":{"id":"free","name":"Free","maxDevices":3,"storageBytes":1},"usage":{"devices":1,"storageBytes":0}}""")
            }
            val status = client.signIn { url ->
                "yuyu://callback?code=local&state=" + URI(url).query.substringAfter("state=").substringBefore('&')
            }
            assertEquals(user, (status as AccountStatus.SignedIn).account.profile.id)
        }
        f.respond = { _, _ -> reply(revoked, 409) }
        assertTrue(runCatching { client.delegateDaemon(info(), approval = stale) }.isFailure)
        assertEquals(1, f.paths.count { it == prepare })
        assertTrue(runCatching { client.reviewed() }.isFailure)
        assertEquals(f.requestId(0), f.requestId(f.paths.lastIndex))
    }

    @Test
    fun revokedPrepareAfterDisconnectMustBeRechecked() = runBlocking {
        val f = Fixture()
        val client = f.account()
        var online = true
        f.respond = { _, _ -> online = false; reply(revoked, 409) }
        val tap = checkNotNull(client.reviewDaemon(host))
        assertTrue(runCatching { client.delegateDaemon(info(), approval = tap) { check(online) } }.isFailure)
        assertTrue(runCatching { client.reviewed() }.isFailure)
        assertEquals(f.requestId(0), f.requestId(1))
        assertEquals(listOf(prepare, prepare), f.paths)
    }

    @Test
    fun refreshCannotProveRequestRevocation() = runBlocking {
        val f = Fixture()
        val client = f.account()
        f.respond = { _, _ -> reply("""{"error":"device_conflict"}""", 409) }
        assertTrue(runCatching { client.reviewed() }.isFailure)
        f.now += 2_000
        f.refreshError = reply(revoked, 409)
        assertTrue(runCatching { client.reviewed() }.isFailure)
        assertEquals(listOf(prepare), f.paths)
        f.refreshError = null
        f.respond = { path, _ -> reply(if (path == prepare) prepared else delivered) }
        client.reviewed()
        assertEquals(f.requestId(0), f.requestId(1))
    }

    @Test
    fun pendingApprovalCannotPassAReplacementAlreadyInFlight() = runBlocking {
        val f = Fixture()
        val client = f.account()
        lateinit var queued: DaemonApproval
        f.respond = handler@{ _, _ ->
            if (f.paths.size == 1) return@handler reply(revoked, 409)
            check(f.paths.size == 2)
            queued = checkNotNull(client.reviewDaemon(host))
            assertTrue(runCatching { client.reviewed() }.isFailure)
            reply("""{"error":"device_limit"}""", 403)
        }
        assertTrue(runCatching {
            client.delegateDaemon(info(), approval = client.reviewDaemon(host), reapprove = { true })
        }.isFailure)
        assertEquals(listOf(prepare, prepare), f.paths)
        assertNotEquals(f.requestId(0), f.requestId(1))
        f.respond = { path, _ -> reply(if (path == prepare) prepared else delivered) }
        assertTrue(runCatching { client.delegateDaemon(info(), approval = queued) }.isFailure)
        client.reviewed()
        assertEquals(f.requestId(1), f.requestId(2))
        assertEquals(listOf(prepare, prepare, prepare, handoff), f.paths)
    }

    private class FaultStore : SecretStore {
        private val backing = MemorySecretStore()
        var failWrite = false
        var failRead = false
        var failReadback = false
        var onRead: (() -> Unit)? = null

        override fun read(account: String): ByteArray? {
            if (account.startsWith("yuyu-daemon-retry-")) {
                if (failRead) throw IOException("read failed")
                onRead?.invoke()
            }
            return backing.read(account)
        }

        override fun add(secret: ByteArray, account: String) = backing.add(secret, account)
        override fun write(secret: ByteArray, account: String) {
            if (failWrite) throw IOException("write failed")
            backing.write(secret, account)
            if (failReadback) failRead = true
        }

        override fun delete(account: String) = backing.delete(account)
    }

    @Test
    fun uncertainConflictStorageNeverProvesRevocation() = runBlocking {
        for (fault in listOf("read", "write", "readback")) {
            val secrets = FaultStore()
            val f = Fixture(secrets)
            val client = f.account()
            f.respond = { _, _ ->
                secrets.failRead = fault == "read"
                secrets.failWrite = fault == "write"
                secrets.failReadback = fault == "readback"
                reply(revoked, 409)
            }
            assertTrue(runCatching { client.reviewed() }.isFailure)
            secrets.failRead = false
            secrets.failWrite = false
            secrets.failReadback = false
            f.respond = { path, _ -> reply(if (path == prepare) prepared else delivered) }
            assertTrue(runCatching { client.delegateDaemon(info()) }.isFailure, fault)
            assertEquals(listOf(prepare), f.paths)
            client.reviewed()
            assertEquals(f.requestId(0), f.requestId(1))
        }
    }

    @Test
    fun failureToCommitAReplacementStopsBeforePosting() = runBlocking {
        val secrets = FaultStore()
        val f = Fixture(secrets)
        val client = f.account()
        f.respond = { _, _ -> reply(revoked, 409) }
        assertTrue(runCatching { client.reviewed() }.isFailure)
        assertTrue(runCatching {
            client.delegateDaemon(info(), approval = client.reviewDaemon(host), reapprove = {
                secrets.failWrite = true
                true
            })
        }.isFailure)
        secrets.failWrite = false
        assertTrue(runCatching { client.delegateDaemon(info()) }.isFailure)
        assertEquals(listOf(prepare, prepare), f.paths)
        assertTrue(runCatching { client.reviewed() }.isFailure)
        assertEquals(f.requestId(0), f.requestId(2))
    }

    @Test
    fun disconnectDuringStorageReadCannotConsumeTheReplacement() = runBlocking {
        val secrets = FaultStore()
        val f = Fixture(secrets)
        val client = f.account()
        f.respond = { _, _ -> reply(revoked, 409) }
        assertTrue(runCatching { client.reviewed() }.isFailure)
        var reads = 0
        var online = true
        secrets.onRead = { if (++reads == 2) online = false }
        val tap = checkNotNull(client.reviewDaemon(host))
        assertTrue(runCatching { client.delegateDaemon(info(), approval = tap) { check(online) } }.isFailure)
        secrets.onRead = null
        assertEquals(listOf(prepare), f.paths)
        assertTrue(runCatching { f.account().reviewed() }.isFailure)
        assertEquals(f.requestId(0), f.requestId(1))
    }

    @Test
    fun prepareThenDeliverUsesOnlyVerifiedPendingIdentityAndReservation() = runBlocking {
        val f = Fixture()
        val account = f.account()
        val info = info()
        val grant = account.delegateDaemon(info)
        assertEquals(listOf(prepare, handoff), f.paths)
        assertEquals(listOf("Bearer local-1", "Bearer local-1"), f.authorizations)
        assertEquals("new", f.requests.first()["mode"]!!.jsonPrimitive.content)
        val client = f.requests.first()["client_info"]!!.jsonObject
        assertEquals("daemon", client["kind"]!!.jsonPrimitive.content)
        assertEquals("Studio", client["name"]!!.jsonPrimitive.content)
        assertEquals("user", client["user"]!!.jsonPrimitive.content)
        assertTrue(f.requestId(0).matches(Regex("d1_[A-Za-z0-9_-]{43}")))
        assertFalse(f.requests.first().toString().contains(host))
        assertEquals(Json.parseToJsonElement("""{"familyId":"$family","ticket":"$ticket","action":"deliver"}"""), f.requests.last())
        assertEquals(family, grant.familyId)
        assertEquals(token, grant.refreshToken)
        assertEquals("owner", grant.account.id)
        assertEquals("Ada", grant.account.name)
        assertEquals("/avatar", grant.account.avatarUrl)
        assertEquals("active", grant.subscription)
        assertFalse(grant.toString().contains(ticket))
        assertFalse(grant.toString().contains(token))
    }

    @Test
    fun noVerifiedHostMeansNoRefreshOrLegacyPost() = runBlocking {
        for (id in listOf(null, "", "not-a-host")) {
            val f = Fixture()
            assertTrue(runCatching { f.account().delegateDaemon(info(id)) }.isFailure)
            assertTrue(f.paths.isEmpty())
            assertEquals(0, f.refreshes)
        }
    }

    @Test
    fun pendingIdentitySurvivesDeliveryLossConflictModeAndRestart() = runBlocking {
        val f = Fixture()
        val a = f.account()
        f.respond = { _, _ -> throw IOException("Lost") }
        assertTrue(runCatching { a.delegateDaemon(info()) }.isFailure)
        val pending = f.requestId(0)
        f.respond = { path, _ -> if (path == prepare) reply(prepared) else throw IOException("Lost") }
        assertTrue(runCatching { f.account().delegateDaemon(info(), DaemonDelegationMode.EXISTING) }.isFailure)
        assertEquals(listOf(prepare, prepare, handoff), f.paths)
        assertEquals(pending, f.requestId(1))
        for (reason in listOf(null, "request_revoked", "another")) {
            val field = reason?.let { ""","reason":"$it"""" }.orEmpty()
            f.respond = { _, _ -> reply("""{"error":"device_conflict"$field}""", 409) }
            val before = f.paths.size
            val error = runCatching { f.account().reviewed() }.exceptionOrNull() as AccountServiceException
            assertEquals(reason, error.reason)
            assertEquals(409, error.status)
            assertEquals(before + 1, f.paths.size)
            assertEquals(pending, f.requestId(before))
        }
        for ((account, target) in listOf(
            f.account("other") to host,
            f.account(base = "https://other.invalid") to host,
            f.account() to "b".repeat(32),
        )) {
            assertTrue(runCatching { account.delegateDaemon(info(target)) }.isFailure)
            assertNotEquals(pending, f.requestId(f.paths.lastIndex))
        }
        val reopened = f.account()
        assertTrue(runCatching {
            reopened.delegateDaemon(info(), DaemonDelegationMode.EXISTING, approval = reopened.reviewDaemon(host))
        }.isFailure)
        assertEquals(pending, f.requestId(f.paths.lastIndex))
    }

    @Test
    fun probeTokenAskedForRightAfterARefresh() = runBlocking {
        val f = Fixture()
        f.refreshDelayMs = 100L
        val account = f.account()
        val tokens = withContext(Dispatchers.Unconfined) {
            val first = account.accessToken()
            f.now += 2_000
            listOf(first, account.accessToken())
        }
        assertEquals(listOf("local-1", "local-2"), tokens)
    }

    @Test
    fun probeLostApprovalUnderLoad(): Unit = runBlocking {
        val stop = AtomicBoolean()
        val load = List(8) { thread { while (!stop.get()) Thread.onSpinWait() } }
        val seen = TreeMap<String, Int>()
        repeat(20_000) {
            val f = Fixture()
            var valid = true
            f.respond = { path, body ->
                when {
                    path == prepare -> {
                        f.now += 2_000
                        reply(prepared)
                    }
                    body.str("action") == "discard" -> reply("", 204)
                    else -> reply(delivered)
                }
            }
            val attempt = runCatching {
                f.account().delegateDaemon(info()) {
                    if (f.refreshes == 2) valid = false
                    check(valid)
                }
            }
            val what = "refused=${attempt.isFailure} refreshes=${f.refreshes} action=${f.requests.last().str("action")} bearer=${f.authorizations.last()}"
            seen.merge(what, 1, Int::plus)
        }
        stop.set(true)
        load.forEach { it.join() }
        fail<Unit>("PROBE delegation $seen")
    }

    @Test
    fun lostApprovalAfterRefreshCanOnlyDiscardTheOriginalTicket() = runBlocking {
        val f = Fixture()
        var valid = true
        f.respond = { path, body ->
            when {
                path == prepare -> {
                    f.now += 2_000
                    reply(prepared)
                }
                body["action"]?.jsonPrimitive?.content == "discard" -> reply("", 204)
                else -> reply(delivered)
            }
        }
        val account = f.account()
        val attempt = runCatching {
            account.delegateDaemon(info()) {
                if (f.refreshes == 2) valid = false
                check(valid)
            }
        }
        assertTrue(attempt.isFailure)
        assertEquals(listOf(prepare, handoff), f.paths)
        assertEquals(Json.parseToJsonElement("""{"familyId":"$family","ticket":"$ticket","action":"discard"}"""), f.requests.last())
        assertEquals("Bearer local-2", f.authorizations.last())
        f.respond = { _, _ -> reply("""{"error":"device_conflict"}""", 409) }
        assertTrue(runCatching { f.account().delegateDaemon(info()) }.isFailure)
        assertEquals(f.requestId(0), f.requestId(2))
    }

    @Test
    fun fiveMinuteLimitNeverCreatesAFreshGrantOrTreatsDiscardAsRelease() = runBlocking {
        val f = Fixture()
        f.respond = { path, _ ->
            if (path == prepare) {
                f.now += 300_000
                reply(prepared)
            } else reply("", 204)
        }
        assertTrue(runCatching { f.account().delegateDaemon(info()) }.isFailure)
        assertEquals(listOf(prepare, handoff), f.paths)
        assertEquals("discard", f.requests.last().str("action"))
        f.respond = { _, _ -> reply("""{"error":"device_conflict"}""", 409) }
        assertTrue(runCatching { f.account().delegateDaemon(info()) }.isFailure)
        assertEquals(f.requestId(0), f.requestId(2))
    }

    @Test
    fun bearerChallengeRevalidatesBeforeReusingTheSameTicket() = runBlocking {
        for (approve in listOf(false, true)) {
            val f = Fixture()
            f.respond = { path, body ->
                when {
                    path == prepare -> reply(prepared)
                    f.paths.size == 2 -> reply("""{"error":"invalid_token"}""", 401)
                    body.str("action") == "discard" -> reply("", 204)
                    else -> reply(delivered)
                }
            }
            val result = runCatching {
                f.account().delegateDaemon(info()) { check(approve || f.refreshes < 2) }
            }
            assertEquals(approve, result.isSuccess)
            assertEquals(listOf(prepare, handoff, handoff), f.paths)
            assertEquals(listOf("Bearer local-1", "Bearer local-1", "Bearer local-2"), f.authorizations)
            assertEquals(ticket, f.requests.last().str("ticket"))
            assertEquals(if (approve) "deliver" else "discard", f.requests.last().str("action"))
        }
    }

    @Test
    fun changedHostOrLoginCannotSpendAReservation() = runBlocking {
        for (signOut in listOf(false, true)) {
            val f = Fixture()
            val account = f.account()
            val info = info()
            f.respond = { path, _ ->
                if (path == prepare) {
                    if (signOut) account.signOut() else info.verifiedHostId = "b".repeat(32)
                    reply(prepared)
                } else reply("{}")
            }
            assertTrue(runCatching { account.delegateDaemon(info) }.isFailure)
            assertEquals(if (signOut) listOf(prepare, "/api/oauth/revoke") else listOf(prepare), f.paths)
        }
    }

    @Test
    fun rejectedOrUncertainDeliveryNeverRevokesOrSignsOutThePhone() = runBlocking {
        for (reply in listOf(
            reply("""{"error":"invalid_grant","reason":"expired"}""", 400),
            reply("""{"error":"device_conflict","reason":"request_revoked"}""", 409),
            reply("""{"access_token":"not-a-refresh"}"""),
            reply(prepared),
            reply("""{"refresh_token":" "}"""),
            reply("", 204),
        )) {
            val f = Fixture()
            f.respond = { path, _ -> if (path == prepare) reply(prepared) else reply }
            val account = f.account()
            assertTrue(runCatching { account.delegateDaemon(info()) }.isFailure)
            assertEquals(listOf(prepare, handoff), f.paths)
            assertTrue(account.status.value is AccountStatus.SignedIn)
        }
    }

    @Test
    fun malformedOrLegacyPrepareCannotDeliverOrFallBack() = runBlocking {
        for (response in listOf(
            reply("", 404), reply("", 405), reply("", 204), reply(delivered),
            reply(prepared.replace(ticket, "short")), reply(prepared.replace(family, "invalid")),
            reply(prepared.replace("owner", "different")), reply(prepared.replace("\"active\"", "true")),
            reply(prepared.replace("\"Ada\"", "9")), reply(prepared.replace("\"ticket\"", "\"access_token\"")),
        )) {
            val f = Fixture()
            f.respond = { _, _ -> response }
            assertTrue(runCatching { f.account().delegateDaemon(info()) }.isFailure)
            assertEquals(listOf(prepare), f.paths)
        }
    }

    @Test
    fun sameWelcomeCannotIssueTwiceWhileAnotherConnectionSharesThePendingId() = runBlocking {
        val f = Fixture()
        val account = f.account()
        val same = info()
        var duplicate: Throwable? = null
        f.respond = { path, _ ->
            if (path == prepare && f.paths.size == 1) {
                duplicate = runCatching { account.delegateDaemon(same) }.exceptionOrNull()
                runCatching { account.delegateDaemon(info(), DaemonDelegationMode.EXISTING) }
                reply(prepared)
            } else if (path == handoff) reply(delivered) else reply("""{"error":"device_conflict"}""", 409)
        }
        account.delegateDaemon(same)
        assertTrue(duplicate is IllegalStateException)
        assertEquals(listOf(prepare, prepare, handoff), f.paths)
        assertEquals(f.requestId(0), f.requestId(1))
    }

    @Test
    fun prepareReportsDeviceLimitWithoutRetry() = runBlocking {
        val f = Fixture()
        f.respond = { _, _ -> reply("""{"error":"device_limit","devices":5,"maxDevices":5}""", 409) }
        val ex = runCatching { f.account().delegateDaemon(info()) }.exceptionOrNull() as AccountServiceException
        assertEquals("device_limit", ex.code)
        assertEquals(5, ex.devices)
        assertEquals(5, ex.maxDevices)
        assertEquals(listOf(prepare), f.paths)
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
        assertEquals("yuyu-daemon", capturedForm["client_id"])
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
                  "user": "deploy",
                  "verifiedHostId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  "device_id": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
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
        assertNull(daemon.clientInfo.verifiedHostId)
        assertNull(daemon.clientInfo.toJson()["device_id"])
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
            refreshToken = "rt_1",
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

    @Test
    fun quotaIsNotARevocationAndRetryUsesTheSameId() = runBlocking {
        val f = Fixture()
        val normal = f.respond
        f.respond = { _, _ -> reply("""{"error":"device_limit"}""", 409) }
        assertTrue(runCatching { f.account().delegateDaemon(info()) }.isFailure)
        f.respond = normal
        val blocked = runCatching { f.account().delegateDaemon(info(), DaemonDelegationMode.EXISTING) }
        assertEquals("device_limit", (blocked.exceptionOrNull() as AccountServiceException).code)
        f.account().reviewed()
        assertEquals(f.requestId(0), f.requestId(1))
    }

    @Test
    fun sevenDaysIsAnAbsoluteLimitEvenAfterRestartOrClockRollback() = runBlocking {
        val week = 604_800_000L
        for (elapsed in listOf(week, 31 * 86_400_000L, -1L)) {
            val f = Fixture()
            f.now = 1000
            f.account().reviewed()
            f.now += week - 1
            f.account().delegateDaemon(info())
            assertEquals(f.requestId(0), f.requestId(2))
            f.now = 1000 + elapsed
            val client = f.account()
            assertTrue(runCatching { client.delegateDaemon(info(), DaemonDelegationMode.EXISTING) }.isFailure)
            assertEquals(4, f.paths.size)
            assertTrue(runCatching { client.reviewed() }.isFailure)
            client.delegateDaemon(info(), approval = client.reviewDaemon(host), reapprove = {
                assertEquals(DaemonReapproval.EXPIRED, it)
                true
            })
            assertNotEquals(f.requestId(0), f.requestId(4))
            f.account().reviewed()
            assertEquals(f.requestId(4), f.requestId(6))
        }
    }


    @Test
    fun legacyNonceAlwaysRequiresASeparateLiveConsent() = runBlocking {
        for (size in listOf(32, 33)) {
            val f = Fixture()
            val client = f.account()
            val key = checkNotNull(client.reviewDaemon(host)).key
            f.secrets.write(ByteArray(size), key)
            assertTrue(runCatching { client.delegateDaemon(info()) }.isFailure)
            assertTrue(runCatching { client.reviewed() }.isFailure)
            assertTrue(f.paths.isEmpty())
            val reloaded = f.account()
            reloaded.delegateDaemon(info(), approval = reloaded.reviewDaemon(host), reapprove = {
                assertEquals(DaemonReapproval.EXPIRED, it)
                true
            })
            assertEquals(listOf(prepare, handoff), f.paths)
            assertEquals(41, f.secrets.read(key)!!.size)
        }
    }

    @Test
    fun pausedApprovalCannotSurviveExpiryDisconnectOrAChangedRecord() = runBlocking {
        for (drift in listOf("clock", "offline", "record", "signout")) {
            val f = Fixture()
            val client = f.account()
            val tap = checkNotNull(client.reviewDaemon(host))
            var online = true
            f.respond = { _, _ -> reply(revoked, 409) }
            val result = runCatching {
                client.delegateDaemon(info(), approval = tap, reapprove = {
                    when (drift) {
                        "clock" -> f.now += 60_000
                        "offline" -> online = false
                        "record" -> f.secrets.write(ByteArray(32), tap.key)
                        "signout" -> client.signOut()
                    }
                    true
                }) { check(online) }
            }
            assertTrue(result.isFailure)
            assertEquals(1, f.paths.count { it == prepare })
            assertTrue(handoff !in f.paths)
        }
    }

}
