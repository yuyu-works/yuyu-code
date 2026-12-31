package com.anzhiyu.yuyucode.kit.account

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.CsvSource
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.voice.VoiceInputSecretStore
import com.anzhiyu.yuyucode.kit.voice.VolcengineCredentials
import java.net.InetSocketAddress
import java.net.URI
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

@OptIn(ExperimentalCoroutinesApi::class)
class AccountTest {

    internal class FakeAccountServer {
        private val lock = Any()
        val codes = HashMap<String, String>()

        /** What each request for tokens said, in order. */
        val tokenRequests = mutableListOf<Map<String, String>>()
        val refreshTokens = HashMap<String, Pair<Int, Boolean>>()
        val accessTokens = HashMap<String, Int>()
        val revokedFamilies = HashMap<Int, String>()
        var families = 0
        var refreshes = 0
        val revokes = mutableListOf<String>()

        /** What the next requests to revoke get in place of an answer: a status, or 0 when none gets through. */
        val revokeFaults = ArrayDeque<Int>()
        var accountId = "account-a"
        var profileName: String? = "Ada"
        val others = mutableListOf(Triple("cli-mac", "desktop", "Mac Studio"))
        var exchangeError: Pair<Int, String>? = null
        val reports = mutableListOf<Map<String, ByteArray>>()
        val reportIds = mutableListOf<String?>()
        val reportTimeouts = mutableListOf<Long?>()
        val reportAcceptLanguages = mutableListOf<String?>()
        var onReportResponse: (suspend () -> Unit)? = null
        var onCapabilityResponse: (suspend () -> Unit)? = null
        var rejectReportsWithUnauthorized: Boolean = false
        var useInvalidTokenForReports = false
        var ownClientName: String = "Pixel 9"
        var ownClientOs: String = "Android 15"
        var ownClientVersion: String? = null
        var ownClientArch: String? = null
        /** 为 null 时正常处理 PATCH /api/v1/me/clients/current；设为 404/405/500 可模拟旧版或故障服务。 */
        var patchClientErrorStatus: Int? = null
        var patchClientDelayMs: Long = 0L
        var failNextPatchWithNetwork: Boolean = false
        var relayTokenGroupsJson: String? = null
        val patchRequests = mutableListOf<AccountHttpRequest>()
        val patchPayloads = mutableListOf<Map<String, String>>()

        var baseUrl = "https://www.kettu.test"

        fun service(nowMs: () -> Long = System::currentTimeMillis): AccountService =
            AccountService(
                baseUrl = baseUrl,
                fetcher = { req ->
                    delay(15)
                    val path = URI(req.url).path
                    if (path == "/api/v1/me/clients/current" && req.method == "PATCH") {
                        val extraDelay = synchronized(lock) { patchClientDelayMs }
                        if (extraDelay > 0L) delay(extraDelay)
                        val dropNet = synchronized(lock) {
                            val v = failNextPatchWithNetwork
                            failNextPatchWithNetwork = false
                            v
                        }
                        if (dropNet) throw java.io.IOException("simulated offline")
                    }
                    val response = handle(req)
                    if (path == "/api/v1/reports/capabilities") onCapabilityResponse?.invoke()
                    if (path == "/api/v1/reports") onReportResponse?.invoke()
                    response
                },
                nowMs = nowMs,
            )

        /** Goes back to the app with a code or the [error]. The answer says that it is from the servers in [named]. */
        fun approve(signInUrl: String, named: List<String> = emptyList(), error: String? = null): String {
            val query = YuyuAccount.parseQueryParams(signInUrl)
            val outcome = if (error != null) {
                "error=$error"
            } else {
                val code = "code-${UUID.randomUUID()}"
                synchronized(lock) {
                    codes[code] = query["code_challenge"] ?: ""
                }
                "code=$code"
            }
            val servers = named.joinToString("") { "&iss=" + URLEncoder.encode(it, "UTF-8") }
            return "${AccountService.DEFAULT_REDIRECT_URI}?$outcome$servers&state=${query["state"]}"
        }

        private fun handle(req: AccountHttpRequest): AccountHttpResponse {
            val path = URI(req.url).path
            val isMultipart = req.contentType?.startsWith("multipart/") == true
            val form = if (isMultipart) emptyMap() else parseForm(req.body?.toString(Charsets.UTF_8) ?: "")
            val (status, body) = synchronized(lock) {
                when {
                    path == "/api/oauth/token" -> handleToken(form)
                    path == "/api/oauth/revoke" -> {
                        val tok = form["token"] ?: ""
                        revokes.add(tok)
                        when (val fault = revokeFaults.removeFirstOrNull()) {
                            null -> Unit
                            0 -> throw java.io.IOException("simulated offline")
                            else -> return@synchronized fault to """{"error":"server_error","message":"About $tok"}"""
                        }
                        refreshTokens[tok]?.first?.let { revokedFamilies[it] = "signed_out" }
                        200 to ""
                    }
                    path == "/api/v1/me" -> {
                        if (bearer(req) == null) return@synchronized invalidToken
                        val nameJson = profileName?.let { "\"$it\"" } ?: "null"
                        200 to """{"account":{"id":"$accountId","email":"ada@example.com","name":$nameJson,"avatarUrl":"/api/v1/avatars/a.webp"},"subscription":{"status":"none"},"plan":{"id":"free","name":"Free","maxDevices":3,"storageBytes":104857600},"usage":{"devices":2,"storageBytes":1024}}"""
                    }
                    path == "/api/v1/me/clients" && req.method == "GET" -> {
                        val fam = bearer(req) ?: return@synchronized invalidToken
                        val verJson = ownClientVersion?.let { "\"$it\"" } ?: "null"
                        val archJson = ownClientArch?.let { "\"$it\"" } ?: "null"
                        val own = """{"id":"family-$fam","kind":"android","name":"$ownClientName","os":"$ownClientOs","version":$verJson,"arch":$archJson,"current":true}"""
                        val rest = others.map { (id, kind, name) ->
                            """{"id":"$id","kind":"$kind","name":"$name","os":"macOS 26","version":"0.3.0","lastUsedAt":"2026-11-08T09:41:00.000Z","current":false}"""
                        }
                        200 to """{"clients":[${(listOf(own) + rest).joinToString(",")}]}"""
                    }
                    path == "/api/v1/me/clients/current" && req.method == "PATCH" -> {
                        patchRequests.add(req)
                        val fam = bearer(req) ?: return@synchronized invalidToken
                        val forcedStatus = patchClientErrorStatus
                        if (forcedStatus != null) {
                            return@synchronized forcedStatus to """{"error":"unsupported","message":"status $forcedStatus"}"""
                        }
                        val parsed = Json.parseToJsonElement(req.body?.toString(Charsets.UTF_8) ?: "{}").jsonObject
                        val flat = LinkedHashMap<String, String>()
                        for ((k, v) in parsed) {
                            flat[k] = v.toString().trim('"')
                        }
                        patchPayloads.add(flat)
                        flat["name"]?.let { ownClientName = it }
                        flat["os"]?.let { ownClientOs = it }
                        flat["version"]?.let { ownClientVersion = it }
                        flat["arch"]?.let { ownClientArch = it }
                        val verJson = ownClientVersion?.let { "\"$it\"" } ?: "null"
                        val archJson = ownClientArch?.let { "\"$it\"" } ?: "null"
                        200 to """{"client":{"id":"family-$fam","kind":"android","name":"$ownClientName","os":"$ownClientOs","version":$verJson,"arch":$archJson,"current":true}}"""
                    }
                    path.startsWith("/api/v1/me/clients/") && req.method == "DELETE" -> {
                        if (bearer(req) == null) return@synchronized invalidToken
                        val id = path.removePrefix("/api/v1/me/clients/")
                        val removed = others.removeIf { it.first == id }
                        if (removed) 204 to "" else 404 to """{"error":"client_not_found","message":"Not found"}"""
                    }
                    path == "/api/v1/relay/token" && req.method == "POST" -> {
                        if (bearer(req) == null) return@synchronized invalidToken
                        val groupsField = relayTokenGroupsJson?.let { ""","relayGroups":$it""" } ?: ""
                        200 to """{"token":"kr1.opaque-relay-token","expiresAt":1763203600000$groupsField}"""
                    }
                    path == "/api/v1/reports/capabilities" -> {
                        check(req.method == "GET" && req.body == null && bearer(req) != null)
                        200 to """{"assistantConsent":"v1"}"""
                    }
                    path == "/api/v1/reports" && req.method == "POST" -> {
                        reportTimeouts.add(req.timeoutMs)
                        reportAcceptLanguages.add(req.headers["Accept-Language"])
                        val ct = req.contentType ?: ""
                        val boundary = ct.removePrefix("multipart/form-data; boundary=")
                        val parts = parseMultipart(req.body ?: ByteArray(0), boundary)
                        reportIds.add(parts["submissionId"]?.decodeToString())
                        if (rejectReportsWithUnauthorized) return@synchronized unauthorizedReport
                        if (bearer(req) == null) return@synchronized if (useInvalidTokenForReports) invalidToken else unauthorizedReport
                        val bundle = parts["bundle"] ?: ByteArray(0)
                        val hasZipLocalHeader = bundle.size >= 4 &&
                            bundle[0] == 0x50.toByte() &&
                            bundle[1] == 0x4b.toByte() &&
                            bundle[2] == 0x03.toByte() &&
                            bundle[3] == 0x04.toByte()
                        if (!hasZipLocalHeader) {
                            return@synchronized 400 to """{"error":"invalid_request","message":"`bundle` must be a zip file."}"""
                        }
                        reports.add(parts)
                        201 to """{"id":"KR-7ZQ4MX"}"""
                    }
                    else -> 404 to """{"error":"not_found","message":"Not found"}"""
                }
            }
            return AccountHttpResponse(statusCode = status, body = body.toByteArray(Charsets.UTF_8))
        }

        private fun bearer(req: AccountHttpRequest): Int? {
            val auth = req.headers["Authorization"] ?: return null
            val token = auth.removePrefix("Bearer ")
            val fam = accessTokens[token] ?: return null
            return if (fam in revokedFamilies) null else fam
        }

        private fun handleToken(form: Map<String, String>): Pair<Int, String> {
            tokenRequests.add(form)
            fun issue(family: Int): Pair<Int, String> {
                val access = "access-${UUID.randomUUID()}"
                val refresh = "refresh-${UUID.randomUUID()}"
                accessTokens[access] = family
                refreshTokens[refresh] = family to false
                return 200 to """{"access_token":"$access","token_type":"Bearer","expires_in":3600,"refresh_token":"$refresh"}"""
            }
            if (form["client_id"] != AccountService.DEFAULT_CLIENT_ID) {
                return 401 to """{"error":"invalid_client","error_description":"Unknown client_id"}"""
            }
            return when (form["grant_type"]) {
                "authorization_code" -> {
                    exchangeError?.let { return it }
                    val challenge = codes.remove(form["code"] ?: "")
                        ?: return 400 to """{"error":"invalid_grant","error_description":"Not valid"}"""
                    val verifier = form["code_verifier"] ?: ""
                    if (form["redirect_uri"] != AccountService.DEFAULT_REDIRECT_URI || PKCE.fromVerifier(verifier).challenge != challenge) {
                        return 400 to """{"error":"invalid_grant","error_description":"PKCE mismatch"}"""
                    }
                    families += 1
                    issue(families)
                }
                "refresh_token" -> {
                    refreshes += 1
                    val tok = form["refresh_token"] ?: ""
                    val entry = refreshTokens[tok]
                        ?: return 400 to """{"error":"invalid_grant","error_description":"Not valid"}"""
                    revokedFamilies[entry.first]?.let { reason ->
                        return 400 to """{"error":"invalid_grant","error_description":"Signed out","reason":"$reason"}"""
                    }
                    if (entry.second) {
                        revokedFamilies[entry.first] = "refresh_token_reused"
                        return 400 to """{"error":"invalid_grant","error_description":"Used twice","reason":"refresh_token_reused"}"""
                    }
                    refreshTokens[tok] = entry.first to true
                    issue(entry.first)
                }
                else -> 400 to """{"error":"unsupported_grant_type","error_description":"Unsupported"}"""
            }
        }

        private fun parseForm(text: String): Map<String, String> =
            YuyuAccount.parseQueryParams("https://x/?$text")

        private fun parseMultipart(body: ByteArray, boundary: String): Map<String, ByteArray> {
            val raw = body.toString(Charsets.ISO_8859_1)
            val delim = "--$boundary"
            val parts = LinkedHashMap<String, ByteArray>()
            for (chunk in raw.split(delim)) {
                val idx = chunk.indexOf("\r\n\r\n")
                if (idx < 0) continue
                val head = chunk.substring(0, idx)
                val match = Regex("""name="([^"]+)"""").find(head) ?: continue
                val valueStr = chunk.substring(idx + 4).removeSuffix("\r\n")
                parts[match.groupValues[1]] = valueStr.toByteArray(Charsets.ISO_8859_1)
            }
            return parts
        }

        private val invalidToken = 401 to """{"error":"invalid_token","message":"Invalid token"}"""
        private val unauthorizedReport = 401 to """{"error":"unauthorized","message":"The access token is missing, expired or revoked."}"""
    }

    @Test
    fun `PKCE 严格遵循 RFC 7636 S256 标准向量`() {
        val pkce = PKCE.fromVerifier("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", pkce.challenge)

        val generated = PKCE.generate()
        assertEquals(43, generated.verifier.length)
        assertEquals(PKCE.fromVerifier(generated.verifier).challenge, generated.challenge)
        assertNotEquals(generated.verifier, PKCE.generate().verifier)
    }

    @Test
    fun `YuyuAccount 完整登录、单飞刷新、接口调用、报告提交与登出测试`() = runBlocking {
        val server = FakeAccountServer()
        val secrets = MemorySecretStore()
        val clientInfo = AccountClientInfo(
            name = "Pixel 9", os = "Android 15", arch = "arm64", version = "0.1.0", deviceId = UUID.randomUUID().toString(),
        )
        val account = YuyuAccount(
            service = server.service(),
            store = AccountStore(secrets),
            client = clientInfo,
            language = { "en" },
        )

        var openedUrl: String? = null
        val status = account.signIn { url ->
            openedUrl = url
            server.approve(url)
        }
        assertNotNull(openedUrl)
        assertTrue(openedUrl!!.startsWith("https://www.kettu.test/en/signin/app/?"))
        val query = YuyuAccount.parseQueryParams(openedUrl!!)
        assertEquals(AccountService.DEFAULT_CLIENT_ID, query["client_id"])
        assertEquals(AccountService.DEFAULT_REDIRECT_URI, query["redirect_uri"])
        assertEquals("S256", query["code_challenge_method"])
        val parsedClient = Json.parseToJsonElement(query["client_info"]!!).jsonObject
        assertEquals("android", parsedClient.str("kind"))
        assertEquals("Pixel 9", parsedClient.str("name"))
        assertEquals(clientInfo.deviceId, parsedClient.str("device_id"))
        account.syncClientMetadata()
        assertEquals(clientInfo.deviceId, server.patchPayloads.single()["deviceId"])

        val signedIn = status.accountOrNull!!
        assertEquals("ada@example.com", signedIn.profile.email)
        assertEquals("Ada", signedIn.profile.displayName)
        assertEquals("https://www.kettu.test/api/v1/avatars/a.webp", signedIn.profile.avatarUrl)
        assertEquals(AccountPlan("free", "Free", 3, 104_857_600L), signedIn.plan)
        assertEquals(AccountUsage(2, 1024L), signedIn.usage)
        assertEquals("https://www.kettu.test/en/account/devices/", account.page("/account/devices/"))

        // 客户端列表与下线设备
        val clients = account.clients()
        assertEquals(2, clients.size)
        assertTrue(clients[0].current)
        assertEquals(AccountClient.Kind.ANDROID, clients[0].kind)
        assertTrue(clients[1].isComputer)
        account.signOutClient("cli-mac")
        assertEquals(1, account.clients().size)

        // 中继令牌
        val rt = account.relayToken()
        assertEquals("kr1.opaque-relay-token", rt.token)
        assertEquals(1763203600000L, rt.expiresAtMs)

        // multipart 问题报告上传
        val zipBytes = byteArrayOf(0x50, 0x4b, 0x03, 0x04, 1, 2, 3)
        val reportId = account.submitReport(zipBytes, "重连缓慢", "0.1.0", "android")
        assertEquals("KR-7ZQ4MX", reportId)
        assertEquals(1, server.reports.size)
        assertArrayEquals(zipBytes, server.reports[0]["bundle"])
        assertEquals("重连缓慢", server.reports[0]["description"]?.toString(Charsets.UTF_8))

        // 并发单飞刷新测试（重新加载账号并模拟立即过期时钟）
        val expiredAccount = YuyuAccount(
            service = server.service(nowMs = { 0L }),
            store = AccountStore(secrets),
            client = clientInfo,
            language = { "en" },
            nowMs = { Long.MAX_VALUE / 2 },
        )
        val tokens = (1..6).map { async { expiredAccount.accessToken() } }.awaitAll().toSet()
        assertEquals(1, tokens.size)
        assertNotNull(tokens.first())
        assertEquals(1, server.refreshes)

        // 登出后撤销令牌并清除本地凭据
        expiredAccount.signOut()
        assertEquals(AccountStatus.PlainSignedOut, expiredAccount.status.value)
        assertNull(secrets.read(AccountStore.ITEM_KEY))
        assertEquals(1, server.revokes.size)
    }

    @Test
    fun `登录失败分类：取消、state 不匹配与 device_limit`() = runBlocking {
        val server = FakeAccountServer()
        val account = YuyuAccount(
            service = server.service(),
            store = AccountStore(MemorySecretStore()),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
        )
        assertEquals(AccountStatus.PlainSignedOut, account.signIn { throw SignInCancelledException() })
        assertEquals(
            AccountStatus.SignedOut(reason = null, failure = SignInFailure.SERVICE),
            account.signIn { "${AccountService.DEFAULT_REDIRECT_URI}?code=abc&state=wrong" },
        )
        assertEquals(
            AccountStatus.SignedOut(reason = null, failure = SignInFailure.DEVICE_LIMIT),
            account.signIn { url ->
                val state = YuyuAccount.parseQueryParams(url)["state"]
                "${AccountService.DEFAULT_REDIRECT_URI}?error=device_limit&state=$state"
            },
        )
    }

    private class LeavingPhone(test: TestScope) {
        val server = FakeAccountServer()
        val secrets = MemorySecretStore()
        val log = mutableListOf<String>()
        val account = YuyuAccount(
            service = server.service(),
            store = AccountStore(secrets),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
            log = { log += it },
            dispatcher = StandardTestDispatcher(test.testScheduler),
        )
        val token get() = AccountStore(secrets).read()?.refreshToken

        /** Signs in and out again, and returns the token of that sign-in. */
        suspend fun leave(vararg faults: Int): String {
            account.signIn { server.approve(it) }
            val token = token!!
            server.revokeFaults += faults.toList()
            account.signOut()
            assertEquals(AccountStatus.PlainSignedOut, account.status.value)
            assertNull(secrets.read(AccountStore.ITEM_KEY))
            assertEquals(listOf(token), server.revokes)
            return token
        }
    }

    @Test
    fun `a sign-out the service was away for is sent once more`() {
        for (first in listOf(503, 0)) runTest {
            val phone = LeavingPhone(this)
            val token = phone.leave(first)
            advanceTimeBy(1_400)
            assertEquals(1, phone.server.revokes.size)
            advanceUntilIdle()
            assertEquals(listOf(token, token), phone.server.revokes)
            assertEquals(1, phone.server.revokedFamilies.size)
        }
    }

    @Test
    fun `a sign-out the service refuses is sent once`() {
        for (status in listOf(400, 408, 429)) runTest {
            val phone = LeavingPhone(this)
            phone.leave(status)
            advanceUntilIdle()
            assertEquals(1, phone.server.revokes.size)
        }
    }

    @Test
    fun `a sign-out that fails twice is given up and logged without the token`() = runTest {
        val phone = LeavingPhone(this)
        val token = phone.leave(0, 500)
        advanceUntilIdle()
        assertEquals(listOf(token, token), phone.server.revokes)
        val line = "Signed out here, but not at the account service:"
        assertEquals(listOf("$line no answer", "$line 500 server_error"), phone.log)
    }

    @Test
    fun `the second try of a sign-out leaves a new sign-in alone`() = runTest {
        val phone = LeavingPhone(this)
        val token = phone.leave(503)
        val status = phone.account.signIn { phone.server.approve(it) }
        assertTrue(status is AccountStatus.SignedIn)
        assertEquals(1, phone.server.revokes.size)
        advanceUntilIdle()
        assertEquals(listOf(token, token), phone.server.revokes)
        assertEquals(status, phone.account.status.value)
        assertTrue(phone.token != null && phone.token != token)
        assertEquals(1, phone.server.revokedFamilies.size)
    }

    @Test
    fun signOutResetsVoice() = runBlocking {
        for (revoked in listOf(false, true)) {
            val server = FakeAccountServer()
            val secrets = MemorySecretStore()
            val voice = VoiceInputSecretStore(secrets)
            voice.save(VolcengineCredentials(apiKey = "synthetic"))
            secrets.write(byteArrayOf(42), "unrelated")
            var useVolcengine = true
            val account = YuyuAccount(
                service = server.service(),
                store = AccountStore(secrets, voice) { useVolcengine = false },
                client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
            )
            account.signIn { throw SignInCancelledException() }
            assertNotNull(voice.load())
            assertTrue(useVolcengine)
            assertTrue(account.signIn { server.approve(it) } is AccountStatus.SignedIn)
            val session = account.sessionGeneration
            if (revoked) {
                server.accessTokens.clear()
                server.revokedFamilies[1] = "signed_out"
                account.check()
            } else {
                account.signOut()
            }
            assertTrue(account.status.value is AccountStatus.SignedOut)
            assertNull(account.commitIfCurrent(session) { voice.save(VolcengineCredentials(apiKey = "stale")) })
            assertNull(voice.load())
            assertFalse(useVolcengine)
            assertArrayEquals(byteArrayOf(42), secrets.read("unrelated"))
        }
    }

    @Test
    fun retriesVoiceDeletionOnSignOut() {
        val secrets = MemorySecretStore()
        var attempts = 0
        val voice = VoiceInputSecretStore(object : SecretStore by secrets {
            override fun delete(account: String) {
                check(++attempts > 1)
                secrets.delete(account)
            }
        })
        voice.save(VolcengineCredentials(apiKey = "synthetic"))
        AccountStore(secrets, voice).clearVoiceInput()
        assertNull(voice.load())
        assertEquals(2, attempts)
    }

    @Test
    fun voiceDeletionFailureDoesNotBlockSignOutOrEngineReset() = runBlocking {
        val server = FakeAccountServer()
        val secrets = MemorySecretStore()
        val voice = VoiceInputSecretStore(object : SecretStore by secrets {
            override fun delete(account: String) = error("Simulated storage failure")
        })
        var useVolcengine = true
        val account = YuyuAccount(
            service = server.service(),
            store = AccountStore(secrets, voice) { useVolcengine = false },
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
        )
        assertTrue(account.signIn { server.approve(it) } is AccountStatus.SignedIn)
        account.signOut()
        assertFalse(useVolcengine)
        assertNull(secrets.read(AccountStore.ITEM_KEY))
        assertEquals(AccountStatus.PlainSignedOut, account.status.value)
    }

    private fun account(
        server: FakeAccountServer,
        secrets: SecretStore,
        instanceKey: String = ServerInstance.OFFICIAL_KEY,
    ) = YuyuAccount(
        service = server.service(),
        store = AccountStore(secrets),
        client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
        instanceKey = instanceKey,
    )

    /** Starts a sign-in that waits in the browser for good, as when Android ends the app there. */
    private suspend fun CoroutineScope.signInLeftInBrowser(account: YuyuAccount): Pair<Job, String> {
        val opened = CompletableDeferred<String>()
        val job = launch(Dispatchers.Default) {
            account.signIn { url ->
                opened.complete(url)
                awaitCancellation()
            }
        }
        return job to opened.await()
    }

    @Test
    fun `a callback after the app was ended signs in with the kept verifier`() = runBlocking {
        val server = FakeAccountServer()
        val secrets = MemorySecretStore()
        val first = account(server, secrets)
        val (left, url) = signInLeftInBrowser(first)
        assertEquals(AccountStatus.SigningIn, first.status.value)

        // A new process: the callback comes with nothing waiting for it.
        val relaunched = account(server, secrets)
        assertEquals(AccountStatus.PlainSignedOut, relaunched.status.value)
        val status = relaunched.completeSignIn(server.approve(url))
        assertEquals("ada@example.com", status?.accountOrNull?.profile?.email)
        assertEquals(status, relaunched.status.value)
        assertNotNull(AccountStore(secrets).read()?.refreshToken)
        // The kept sign-in is used once.
        assertNull(secrets.read(AccountStore.PENDING_KEY))
        assertNull(relaunched.completeSignIn(server.approve(url)))
        left.cancel()
    }

    @Test
    fun `a callback with another state or address is ignored and keeps the pending sign-in`() = runBlocking {
        val server = FakeAccountServer()
        val secrets = MemorySecretStore()
        val (left, url) = signInLeftInBrowser(account(server, secrets))
        val relaunched = account(server, secrets)

        // Mismatched state or wrong redirect URI must not consume or cancel the pending sign-in.
        assertNull(relaunched.completeSignIn("${AccountService.DEFAULT_REDIRECT_URI}?code=abc&state=other"))
        assertNull(relaunched.completeSignIn("kettu://x?code=abc&state=other"))
        val state = YuyuAccount.parseQueryParams(url).getValue("state")
        assertNull(relaunched.completeSignIn("yuyu://callback?code=abc&state=$state"))
        assertEquals(AccountStatus.PlainSignedOut, relaunched.status.value)
        assertNotNull(secrets.read(AccountStore.PENDING_KEY))

        // The real callback with the matching state still completes sign-in afterward.
        val status = relaunched.completeSignIn(server.approve(url))
        assertTrue(status is AccountStatus.SignedIn)
        assertEquals("ada@example.com", status?.accountOrNull?.profile?.email)
        assertNull(secrets.read(AccountStore.PENDING_KEY))
        left.cancel()
    }

    @Test
    fun `isCallbackAddress and matchesActiveSignIn require exact redirect URI and active state`() = runBlocking {
        val server = FakeAccountServer()
        val secrets = MemorySecretStore()
        val acc = account(server, secrets)

        assertTrue(YuyuAccount.isCallbackAddress("${AccountService.DEFAULT_REDIRECT_URI}?code=1&state=s"))
        assertFalse(YuyuAccount.isCallbackAddress("${AccountService.DEFAULT_REDIRECT_URI}/?code=1&state=s"))
        assertFalse(YuyuAccount.isCallbackAddress("${AccountService.DEFAULT_REDIRECT_URI}?code=1&state=s#extra"))
        assertFalse(YuyuAccount.isCallbackAddress("kettu://callback?code=1&state=s"))
        assertFalse(YuyuAccount.isCallbackAddress("kettu://anything?code=1&state=s"))
        assertFalse(YuyuAccount.isCallbackAddress("sh.kettu.ios:/signin/callback?code=1&state=s"))
        assertFalse(YuyuAccount.isCallbackAddress("com.anzhiyu.yuyucode.android://other/signin/callback?code=1&state=s"))
        assertFalse(YuyuAccount.isCallbackAddress("com.anzhiyu.yuyucode.android:/other/callback?code=1&state=s"))

        val opened = CompletableDeferred<String>()
        val callback = CompletableDeferred<String>()
        val job = launch(Dispatchers.Default) {
            acc.signIn { url ->
                opened.complete(url)
                callback.await()
            }
        }
        val authUrl = opened.await()
        val state = YuyuAccount.parseQueryParams(authUrl)["state"]!!

        assertFalse(acc.matchesActiveSignIn("${AccountService.DEFAULT_REDIRECT_URI}?code=1&state=wrong"))
        assertFalse(acc.matchesActiveSignIn("${AccountService.DEFAULT_REDIRECT_URI}?code=1"))
        assertFalse(acc.matchesActiveSignIn("kettu://x?code=1&state=$state"))
        assertFalse(acc.matchesActiveSignIn("${AccountService.DEFAULT_REDIRECT_URI}?code=1&state=$state&state=wrong"))
        assertTrue(acc.matchesActiveSignIn("${AccountService.DEFAULT_REDIRECT_URI}?code=1&state=$state"))
        assertTrue(acc.matchesActiveSignIn("${AccountService.DEFAULT_REDIRECT_URI}?error=access_denied&state=$state"))

        callback.complete(server.approve(authUrl))
        job.join()
        assertTrue(acc.status.value is AccountStatus.SignedIn)
        assertFalse(acc.matchesActiveSignIn("${AccountService.DEFAULT_REDIRECT_URI}?code=1&state=$state"))
    }

    @Test
    fun `nothing is completed without a sign-in that was started`() = runBlocking {
        val server = FakeAccountServer()
        val account = account(server, MemorySecretStore())
        assertNull(account.completeSignIn("${AccountService.DEFAULT_REDIRECT_URI}?code=abc&state=s"))
        assertEquals(AccountStatus.PlainSignedOut, account.status.value)
    }

    @Test
    fun `a sign-in the user cancelled is not completed later`() = runBlocking {
        val server = FakeAccountServer()
        val secrets = MemorySecretStore()
        val account = account(server, secrets)
        var opened = ""
        assertEquals(
            AccountStatus.PlainSignedOut,
            account.signIn { url ->
                opened = url
                throw SignInCancelledException()
            },
        )
        assertNull(account.completeSignIn(server.approve(opened)))
        assertEquals(AccountStatus.PlainSignedOut, account.status.value)
    }

    @Test
    fun `a sign-in whose page went away completes from its callback`() = runBlocking {
        val server = FakeAccountServer()
        val secrets = MemorySecretStore()
        val account = account(server, secrets)
        val (left, url) = signInLeftInBrowser(account)
        left.cancelAndJoin()
        assertEquals(AccountStatus.PlainSignedOut, account.status.value)
        val status = account.completeSignIn(server.approve(url))
        assertTrue(status is AccountStatus.SignedIn)
    }

    /**
     * How a sign-in ends that the browser comes back from with what [answer] makes of its address. With
     * [isRestarted], a new process gets the callback.
     */
    private suspend fun CoroutineScope.signIn(
        server: FakeAccountServer,
        secrets: SecretStore,
        isRestarted: Boolean,
        instanceKey: String = ServerInstance.OFFICIAL_KEY,
        answer: (url: String) -> String,
    ): AccountStatus? {
        val account = account(server, secrets, instanceKey)
        if (!isRestarted) return account.signIn { answer(it) }
        val (left, url) = signInLeftInBrowser(account)
        return account(server, secrets, instanceKey).completeSignIn(answer(url)).also { left.cancel() }
    }

    @Test
    fun `a sign-in does not count when another server answered`() = runBlocking {
        val base = FakeAccountServer().baseUrl
        val other = "https://www.other.test"
        val misnamed = listOf(
            listOf(other),
            listOf("$base/"),
            listOf(base.replace("www", "WWW")),
            listOf("$base:443"),
            listOf(""),
            listOf(base, base),
            listOf(base, other),
            listOf(other, base),
        )
        for (named in misnamed) for (error in listOf(null, "access_denied", "device_limit")) {
            for (isRestarted in listOf(false, true)) {
                val case = "$named, $error, restarted: $isRestarted"
                val server = FakeAccountServer()
                val secrets = MemorySecretStore()
                var url = ""
                val outcome = signIn(server, secrets, isRestarted) {
                    url = it
                    server.approve(it, named, error)
                }
                assertEquals(AccountStatus.SignedOut(null, SignInFailure.WRONG_SERVER), outcome, case)
                assertNull(secrets.read(AccountStore.PENDING_KEY), case)
                // It is over, so the right answer comes too late.
                assertNull(account(server, secrets).completeSignIn(server.approve(url, listOf(base))), case)
                assertTrue(server.tokenRequests.isEmpty(), case)
            }
        }
    }

    @Test
    fun `a sign-in goes on as ever when its server answered or none is named`() = runBlocking {
        val base = FakeAccountServer().baseUrl
        for (named in listOf(emptyList(), listOf(base))) for (isRestarted in listOf(false, true)) {
            val case = "$named, restarted: $isRestarted"
            val server = FakeAccountServer()
            val outcome = signIn(server, MemorySecretStore(), isRestarted) { server.approve(it, named) }
            assertEquals("ada@example.com", outcome?.accountOrNull?.profile?.email, case)
            val request = server.tokenRequests.single()
            assertEquals(
                listOf("client_id", "code", "code_verifier", "grant_type", "redirect_uri"),
                request.keys.toList(),
                case,
            )
            assertEquals("authorization_code", request["grant_type"], case)
            for ((error, failure) in mapOf("access_denied" to null, "device_limit" to SignInFailure.DEVICE_LIMIT)) {
                assertEquals(
                    AccountStatus.SignedOut(null, failure),
                    signIn(server, MemorySecretStore(), isRestarted) { server.approve(it, named, error) },
                    "$case, $error",
                )
            }
            assertEquals(1, server.tokenRequests.size, case)
        }
    }

    /** Whatever it says of itself, only the service that came with the app may leave its name out. */
    @Test
    fun `an added server that reports the hosted mode has to name itself`() = runBlocking {
        for (isRestarted in listOf(false, true)) {
            val server = FakeAccountServer()
            assertEquals(
                AccountStatus.SignedOut(null, SignInFailure.WRONG_SERVER),
                signIn(server, MemorySecretStore(), isRestarted, ADDED_KEY) { server.approve(it) },
            )
            assertTrue(server.tokenRequests.isEmpty())
            val outcome = signIn(server, MemorySecretStore(), isRestarted, ADDED_KEY) {
                server.approve(it, listOf(server.baseUrl))
            }
            assertTrue(outcome is AccountStatus.SignedIn)
        }
    }

    /** The code goes to the address in use now, so that has to be the one it began at. */
    @Test
    fun `a sign-in goes on only at the address it began at`() = runBlocking {
        val server = FakeAccountServer()
        for ((address, isGood) in listOf(null to true, server.baseUrl to true, "https://old.kettu.test" to false)) {
            val secrets = MemorySecretStore()
            val store = AccountStore(secrets)
            val asked = server.tokenRequests.size
            val outcome = signIn(server, secrets, isRestarted = true) {
                // Without an address, as an earlier version left it.
                store.writePending(checkNotNull(store.readPending()).copy(server = address))
                server.approve(it)
            }
            assertEquals(isGood, outcome is AccountStatus.SignedIn, "$address")
            if (!isGood) assertEquals(AccountStatus.SignedOut(null, SignInFailure.WRONG_SERVER), outcome)
            assertEquals(if (isGood) 1 else 0, server.tokenRequests.size - asked, "$address")
        }
    }

    @Test
    fun reportSubmissionIdSurvivesRefreshOnly() = runBlocking {
        val server = FakeAccountServer().apply { baseUrl = AccountService.PRODUCTION_URL }
        val account = account(server, MemorySecretStore())
        assertTrue(account.signIn { server.approve(it) } is AccountStatus.SignedIn)
        val owner = account.reportOwners.value
        val bundle = byteArrayOf(0x50, 0x4b, 3, 4)
        account.submitReport(bundle, "sample", "1", "android", owner)
        assertEquals(null, server.reportIds.single())
        assertTrue(account.supportsReportAssistant(owner))
        server.accessTokens.clear()
        account.submitReport(bundle, "sample", "1", "android", owner, true)
        account.submitReport(bundle, "sample", "1", "android", owner)
        val ids = server.reportIds.drop(1)
        assertEquals(3, ids.size)
        for (id in ids) assertEquals(id, java.util.UUID.fromString(requireNotNull(id)).toString())
        assertEquals(ids[0], ids[1])
        assertTrue(ids[1] != ids[2])
    }

    @Test
    fun reportReceiptDoesNotFollowTheNextLogin() = runBlocking {
        val server = FakeAccountServer()
        val account = account(server, MemorySecretStore())
        assertTrue(account.signIn { server.approve(it) } is AccountStatus.SignedIn)
        server.onReportResponse = {
            server.onReportResponse = null
            account.signOut()
            server.accountId = "account-b"
            account.signIn { server.approve(it) }
        }
        val failure = runCatching {
            account.submitReport(byteArrayOf(0x50, 0x4b, 3, 4), "sample", "1", "android")
        }.exceptionOrNull()
        assertEquals(1, server.reports.size)
        assertTrue(failure is AccountNotSignedInException)
    }

    @Test
    fun reportAssistantChoiceBelongsToOneUploadAndLogin() = runBlocking {
        val server = FakeAccountServer().apply { baseUrl = AccountService.PRODUCTION_URL }
        val account = account(server, MemorySecretStore())
        assertTrue(account.signIn { server.approve(it) } is AccountStatus.SignedIn)
        val session = account.reportOwners.value
        assertTrue(account.supportsReportAssistant(session))
        val bundle = byteArrayOf(0x50, 0x4b, 0x03, 0x04)
        assertThrows(AccountServiceException::class.java) {
            runBlocking { account.submitReport(byteArrayOf(0), "sample", "1", "android", session, true) }
        }
        assertEquals(1, server.reportTimeouts.size)
        for (selected in listOf(false, true, false)) {
            account.submitReport(bundle, "sample", "1", "android", session, selected)
            val fields = server.reports.last()
            assertEquals(if (selected) "v1" else null, fields["assistantConsent"]?.decodeToString())
            assertArrayEquals(bundle, fields["bundle"])
        }
        account.signOut()
        assertTrue(account.signIn { server.approve(it) } is AccountStatus.SignedIn)
        assertFalse(account.supportsReportAssistant(session))
        assertThrows(AccountNotSignedInException::class.java) {
            runBlocking { account.submitReport(bundle, "sample", "1", "android", session, true) }
        }
        assertEquals(3, server.reports.size)
    }

    @Test
    fun reportAssistantLostReceiptNeedsFeedbackCheck() = runBlocking {
        val server = FakeAccountServer().apply { baseUrl = AccountService.PRODUCTION_URL }
        val account = account(server, MemorySecretStore())
        assertTrue(account.signIn { server.approve(it) } is AccountStatus.SignedIn)
        val owner = account.reportOwners.value
        val bundle = byteArrayOf(0x50, 0x4b, 0x03, 0x04)
        assertTrue(account.supportsReportAssistant(owner))
        server.onReportResponse = { throw java.io.IOException("Lost receipt") }
        assertThrows(ReportUnconfirmedException::class.java) {
            runBlocking { account.submitReport(bundle, "sample", "1", "android", owner, true) }
        }
        assertEquals(1, server.reports.size)
        assertThrows(AccountNetworkException::class.java) {
            runBlocking { account.submitReport(bundle, "sample", "1", "android", owner, false) }
        }
        assertEquals(listOf("v1", null), server.reports.map { it["assistantConsent"]?.decodeToString() })
    }

    @Test
    fun reportAssistantDoesNotTrustAnInvalidReceipt() {
        for (status in listOf(201, 408, 504)) {
            val service = AccountService(fetcher = {
                AccountHttpResponse(status, """{"id":"invalid"}""".toByteArray())
            })
            assertThrows(ReportUnconfirmedException::class.java) {
                runBlocking { service.submitReport("test", byteArrayOf(), "sample", "1", "android", assistantConsent = true) }
            }
        }
    }

    @ParameterizedTest
    @CsvSource("408,true", "503,true", "413,true", "408,false", "503,false")
    fun reportAssistantUploadRequiresAnExplicitRetry(firstStatus: Int, consent: Boolean) {
        val uploads = CopyOnWriteArrayList<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/v1/reports") { exchange ->
            exchange.use {
                uploads.add(it.requestBody.readBytes().decodeToString())
                val status = if (uploads.size == 1) firstStatus else 201
                if (status == 503) it.responseHeaders.add("Retry-After", "0")
                val body = if (status == 201) """{"id":"KR-123ABC"}""" else """{"error":"rejected"}"""
                it.sendResponseHeaders(status, body.length.toLong())
                it.responseBody.write(body.toByteArray())
            }
        }
        server.start()
        try {
            // Keep the hosted consent check and exercise the real HTTP client only on loopback.
            val service = AccountService(fetcher = { request ->
                val url = "http://127.0.0.1:${server.address.port}${URI(request.url).path}"
                AccountService.defaultFetcher.fetch(request.copy(url = url))
            })
            fun send(consent: Boolean) = runBlocking {
                service.submitReport("test", byteArrayOf(0x50, 0x4b, 3, 4), "sample", "1", "android", assistantConsent = consent)
            }

            val first = runCatching { send(consent) }
            assertEquals(1, uploads.size)
            val upload = uploads.single()
            assertTrue(upload.contains("name=\"description\"\r\n\r\nsample\r\n"))
            assertTrue(upload.contains("name=\"version\"\r\n\r\n1\r\n"))
            assertTrue(upload.contains("name=\"platform\"\r\n\r\nandroid\r\n"))
            assertTrue(upload.contains("name=\"bundle\"; filename=\"report.zip\""))
            if (consent) {
                assertTrue(upload.contains("name=\"assistantConsent\"\r\n\r\nv1\r\n"))
            } else {
                assertFalse(upload.contains("name=\"assistantConsent\""))
            }
            val refused = firstStatus == 413
            if (refused || !consent) {
                assertEquals(firstStatus, (first.exceptionOrNull() as AccountServiceException).status)
            } else {
                assertTrue(first.exceptionOrNull() is ReportUnconfirmedException)
            }
            assertEquals("KR-123ABC", send(consent = refused))
            assertEquals(2, uploads.size)
            assertEquals(refused, uploads.last().contains("name=\"assistantConsent\""))
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun reportAssistantIgnoresAChangedProfileDuringLookup() = runBlocking {
        val server = FakeAccountServer().apply { baseUrl = AccountService.PRODUCTION_URL }
        val account = account(server, MemorySecretStore())
        assertTrue(account.signIn { server.approve(it) } is AccountStatus.SignedIn)
        val owner = account.reportOwners.value
        assertTrue(account.supportsReportAssistant(owner))
        server.onCapabilityResponse = {
            server.accountId = "account-b"
            account.check()
        }
        val late = account.supportsReportAssistant(owner)
        assertEquals("account-b", account.status.value.accountOrNull?.profile?.id)
        val result = runCatching {
            account.submitReport(byteArrayOf(0x50, 0x4b, 0x03, 0x04), "sample", "1", "android", owner, true)
        }
        assertTrue(server.reportTimeouts.isEmpty())
        assertTrue(result.exceptionOrNull() is AccountNotSignedInException)
        assertFalse(late)
        server.onCapabilityResponse = null
        server.accountId = "account-a"
        account.check()
        assertEquals("account-a", account.status.value.accountOrNull?.profile?.id)
        assertFalse(account.supportsReportAssistant(owner))
        assertTrue(account.supportsReportAssistant(account.reportOwners.value))
    }

    @Test
    fun reportAssistantRequiresExplicitSupport() = runBlocking {
        for ((status, body) in listOf(404 to """{"assistantConsent":"v1"}""", 200 to "{}", 200 to """{"assistantConsent":true}""")) {
            val service = AccountService(fetcher = { AccountHttpResponse(status, body.toByteArray()) })
            assertFalse(service.supportsReportAssistant("sample"))
        }
        var calls = 0
        val other = AccountService(baseUrl = "https://example.org", fetcher = { calls++; error("unexpected") })
        assertFalse(other.supportsReportAssistant("sample"))
        assertEquals(0, calls)
    }

    @Test
    fun `submitReport uses upload timeout and rejects empty EOCD zip bundles`() = runBlocking {
        val server = FakeAccountServer()
        val account = account(server, MemorySecretStore())
        val status = account.signIn { url -> server.approve(url) }
        assertTrue(status is AccountStatus.SignedIn)

        // An empty 0-entry ZIP written by ZipOutputStream starts with EOCD (PK\x05\x06) instead of
        // a local file header (PK\x03\x04), which the backend rejects with 400 invalid_request.
        val emptyZipEocd = byteArrayOf(
            0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        )
        val err = assertThrows(AccountServiceException::class.java) {
            runBlocking {
                account.submitReport(emptyZipEocd, "Empty archive", "0.0.11", "android 15")
            }
        }
        assertEquals("invalid_request", err.code)
        assertEquals(400, err.status)
        assertEquals(listOf(AccountService.REPORT_UPLOAD_TIMEOUT_MS), server.reportTimeouts)

        val validZip = byteArrayOf(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00)
        val id = account.submitReport(validZip, "Valid archive", "0.0.11", "android 15")
        assertEquals("KR-7ZQ4MX", id)
        assertEquals(1, server.reports.size)
        assertEquals(
            listOf(AccountService.REPORT_UPLOAD_TIMEOUT_MS, AccountService.REPORT_UPLOAD_TIMEOUT_MS),
            server.reportTimeouts,
        )
    }

    @Test
    fun `submitReport refreshes access token once for either expiry code`() = runBlocking {
        val server = FakeAccountServer()
        val account = account(server, MemorySecretStore())
        assertTrue(account.signIn { url -> server.approve(url) } is AccountStatus.SignedIn)

        // Expire only the cached access token server-side while keeping the refresh token valid.
        server.accessTokens.clear()
        val validZip = byteArrayOf(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00)
        val id = account.submitReport(validZip, "Report after token expiry", "0.0.11", "android 15")

        assertEquals("KR-7ZQ4MX", id)
        assertEquals(1, server.refreshes)
        assertEquals(1, server.reports.size)
        server.useInvalidTokenForReports = true
        server.accessTokens.clear()
        assertEquals(id, account.submitReport(validZip, "Second expiry", "0.0.11", "android 15"))
        assertEquals(2, server.refreshes)
        assertEquals(2, server.reports.size)
        assertEquals(4, server.reportTimeouts.size)
        assertTrue(account.status.value is AccountStatus.SignedIn)
    }

    @Test
    fun `submitReport never retries under a replacement sign-in`() = runBlocking {
        for (invalidToken in listOf(false, true)) {
            val server = FakeAccountServer()
            val account = account(server, MemorySecretStore())
            assertTrue(account.signIn { server.approve(it) } is AccountStatus.SignedIn)
            server.useInvalidTokenForReports = invalidToken
            server.accessTokens.clear()
            // Switch accounts while the first upload's rejection is still in transit.
            server.onReportResponse = {
                server.onReportResponse = null
                account.signOut()
                server.accountId = "account-b"
                account.signIn { server.approve(it) }
            }

            val failure = runCatching {
                account.submitReport(byteArrayOf(0x50, 0x4b, 0x03, 0x04), "private", "1", "android")
            }.exceptionOrNull()
            assertTrue(failure is AccountNotSignedInException)
            assertEquals(1, server.reportTimeouts.size)
            assertTrue(server.reports.isEmpty())
            assertEquals(0, server.refreshes)
            assertEquals("account-b", account.status.value.accountOrNull?.profile?.id)
        }
    }

    @Test
    fun `submitReport preserves sign-in if unauthorized persists after refresh`() = runBlocking {
        val server = FakeAccountServer()
        val account = account(server, MemorySecretStore())
        assertTrue(account.signIn { url -> server.approve(url) } is AccountStatus.SignedIn)

        server.rejectReportsWithUnauthorized = true
        val validZip = byteArrayOf(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00)
        val err = assertThrows(AccountServiceException::class.java) {
            runBlocking {
                account.submitReport(validZip, "Still unauthorized", "0.0.11", "android 15")
            }
        }
        assertEquals("unauthorized", err.code)
        assertEquals(401, err.status)
        assertEquals(1, server.refreshes)
        assertTrue(account.status.value is AccountStatus.SignedIn)
    }

    @Test
    fun `updateCurrentClient 发送规范化 PATCH 请求并跳过空补丁`() = runBlocking {
        val server = FakeAccountServer()
        val secrets = MemorySecretStore()
        val account = account(server, secrets)
        assertTrue(account.signIn { url -> server.approve(url) } is AccountStatus.SignedIn)
        val token = account.accessToken()!!

        // 全空或非法字段时不发起任何网络请求
        val skipped = server.service().updateCurrentClient(
            accessToken = token,
            patch = CurrentClientPatch(name = "  \u0007\u202E  ", deviceId = "short"),
        )
        assertNull(skipped)
        assertEquals(0, server.patchRequests.size)

        // 正常字段按服务端限制规范化：剥离控制字符和 BiDi 字符，name 上限 64 且不拆断代理对
        val emojiLongName = "我的手机" + "😀".repeat(40)
        val updated = server.service().updateCurrentClient(
            accessToken = token,
            patch = CurrentClientPatch(
                name = "  \u202E$emojiLongName\u0000  ",
                version = " 0.0.22\n",
                os = "Android 17",
                arch = "arm64-v8a",
                deviceId = "android-device-0001",
            ),
        )
        assertNotNull(updated)
        assertEquals(1, server.patchRequests.size)
        val req = server.patchRequests.single()
        assertEquals("PATCH", req.method)
        assertEquals("https://www.kettu.test/api/v1/me/clients/current", req.url)
        assertEquals("Bearer $token", req.headers["Authorization"])
        assertEquals("application/json", req.headers["Content-Type"])
        assertEquals("application/json", req.headers["Accept"])

        val payload = server.patchPayloads.single()
        val sentName = payload["name"]!!
        assertTrue(sentName.length <= AccountClientMetadata.MAX_PATCH_NAME)
        assertTrue(sentName.startsWith("我的手机"))
        // 确认未产生孤立的高位代理字符
        assertTrue(!Character.isHighSurrogate(sentName.last()))
        assertEquals("0.0.22", payload["version"])
        assertEquals("Android 17", payload["os"])
        assertEquals("arm64-v8a", payload["arch"])
        assertEquals("android-device-0001", payload["deviceId"])
        assertEquals("arm64-v8a", updated!!.arch)
        assertEquals("0.0.22", updated.version)
    }

    @Test
    fun `syncClientMetadata 按快照去重，并在设备名、版本、系统或架构变化时同步`() = runBlocking {
        val server = FakeAccountServer().apply {
            ownClientName = "PJZ110"
            ownClientOs = "Android 16"
            ownClientVersion = "0.0.7"
            ownClientArch = "arm64-v8a"
        }
        val secrets = MemorySecretStore()
        var currentClient = AccountClientInfo(
            name = "一加 13",
            os = "Android 17",
            arch = "arm64-v8a",
            version = "0.0.22",
        )
        val account = YuyuAccount(
            service = server.service(),
            store = AccountStore(secrets),
            clientProvider = { currentClient },
        )
        assertTrue(account.signIn { url -> server.approve(url) } is AccountStatus.SignedIn)

        // 首次启动/恢复登录态同步一次
        account.syncClientMetadata()
        assertEquals(1, server.patchPayloads.size)
        assertEquals("一加 13", server.patchPayloads[0]["name"])
        assertEquals("0.0.22", server.patchPayloads[0]["version"])
        assertEquals("Android 17", server.patchPayloads[0]["os"])
        assertEquals("arm64-v8a", server.patchPayloads[0]["arch"])

        // 重复同步与 check() 对完全相同的快照直接去重，不重复发 PATCH
        account.syncClientMetadata()
        account.check()
        assertEquals(1, server.patchPayloads.size)

        // 仅修改设备名时再次触发同步
        currentClient = currentClient.copy(name = "工作手机")
        account.syncClientMetadata()
        assertEquals(2, server.patchPayloads.size)
        assertEquals("工作手机", server.patchPayloads[1]["name"])

        // 仅修改 arch 时再次触发同步
        currentClient = currentClient.copy(arch = "x86_64")
        account.syncClientMetadata()
        assertEquals(3, server.patchPayloads.size)
        assertEquals("x86_64", server.patchPayloads[2]["arch"])

        // 未再变化时再次去重
        account.syncClientMetadata()
        assertEquals(3, server.patchPayloads.size)
    }

    @Test
    fun `刷新设备列表检测到差异时自动同步并即时返回最新条目，一致时不发 PATCH`() = runBlocking {
        val server = FakeAccountServer().apply {
            ownClientName = "PJZ110"
            ownClientOs = "Android 16"
            ownClientVersion = "0.0.7"
            ownClientArch = "arm64-v8a"
        }
        val secrets = MemorySecretStore()
        var currentClient = AccountClientInfo(
            name = "我的主力机",
            os = "Android 17",
            arch = "arm64-v8a",
            version = "0.0.22",
        )
        val account = YuyuAccount(
            service = server.service(),
            store = AccountStore(secrets),
            clientProvider = { currentClient },
        )
        assertTrue(account.signIn { url -> server.approve(url) } is AccountStatus.SignedIn)

        // 首次拉取设备列表：检测到 name/os/version 与服务端不一致，自动 PATCH 并返回更新后的本机条目
        val firstList = account.clients()
        val own = firstList.first { it.current }
        assertEquals(1, server.patchPayloads.size)
        assertEquals("我的主力机", own.name)
        assertEquals("Android 17", own.os)
        assertEquals("0.0.22", own.version)
        assertEquals("arm64-v8a", own.arch)

        // 再次刷新设备列表：服务端快照与本机完全一致，不再发 PATCH
        val secondList = account.clients()
        assertEquals("我的主力机", secondList.first { it.current }.name)
        assertEquals(1, server.patchPayloads.size)

        // 新进程恢复登录态且服务端数据已经一致时，clients() 也不会触发多余 PATCH
        val restored = YuyuAccount(
            service = server.service(),
            store = AccountStore(secrets),
            clientProvider = { currentClient },
        )
        val restoredList = restored.clients()
        assertEquals("我的主力机", restoredList.first { it.current }.name)
        assertEquals(1, server.patchPayloads.size)
    }

    @Test
    fun `旧服务端返回 404 或 405 时静默降级并在当前登录代内不再重试，网络异常后允许重试`() = runBlocking {
        // 1. 404 静默降级且当前登录代内记忆不支持状态
        val server404 = FakeAccountServer().apply {
            patchClientErrorStatus = 404
        }
        val secrets404 = MemorySecretStore()
        val account404 = YuyuAccount(
            service = server404.service(),
            store = AccountStore(secrets404),
            clientProvider = { AccountClientInfo("OnePlus 13", "Android 17", "arm64-v8a", "0.0.22") },
        )
        assertTrue(account404.signIn { url -> server404.approve(url) } is AccountStatus.SignedIn)
        account404.syncClientMetadata()
        assertEquals(1, server404.patchRequests.size)
        assertTrue(account404.status.value is AccountStatus.SignedIn)

        // 同一次登录代内再次调用 syncClientMetadata 与 clients() 均不再请求 PATCH
        account404.syncClientMetadata("换个名字")
        val list404 = account404.clients()
        assertEquals(1, server404.patchRequests.size)
        assertTrue(list404.any { it.current })

        // 2. 405 同样静默降级，且登出重新登录后允许新登录代重新尝试
        val server405 = FakeAccountServer().apply {
            patchClientErrorStatus = 405
        }
        val account405 = YuyuAccount(
            service = server405.service(),
            store = AccountStore(MemorySecretStore()),
            clientProvider = { AccountClientInfo("OnePlus 13", "Android 17", "arm64-v8a", "0.0.22") },
        )
        assertTrue(account405.signIn { url -> server405.approve(url) } is AccountStatus.SignedIn)
        account405.syncClientMetadata()
        account405.syncClientMetadata("再次改名")
        assertEquals(1, server405.patchRequests.size)

        account405.signOut()
        server405.patchClientErrorStatus = null
        assertTrue(account405.signIn { url -> server405.approve(url) } is AccountStatus.SignedIn)
        account405.syncClientMetadata()
        assertEquals(2, server405.patchRequests.size)
        assertEquals(1, server405.patchPayloads.size)

        // 3. 瞬态网络故障静默降级但不写入已同步快照，后续重试应成功
        val serverNet = FakeAccountServer().apply {
            failNextPatchWithNetwork = true
        }
        val accountNet = YuyuAccount(
            service = serverNet.service(),
            store = AccountStore(MemorySecretStore()),
            clientProvider = { AccountClientInfo("OnePlus 13", "Android 17", "arm64-v8a", "0.0.22") },
        )
        assertTrue(accountNet.signIn { url -> serverNet.approve(url) } is AccountStatus.SignedIn)
        accountNet.syncClientMetadata()
        assertEquals(0, serverNet.patchPayloads.size)
        assertTrue(accountNet.status.value is AccountStatus.SignedIn)

        accountNet.syncClientMetadata()
        assertEquals(1, serverNet.patchPayloads.size)
        assertEquals("OnePlus 13", serverNet.patchPayloads.single()["name"])
    }

    @Test
    fun `并发连续修改设备名按串行队列收敛至最新目标快照，且 token 过期时自动刷新重试`() = runBlocking {
        val server = FakeAccountServer().apply {
            patchClientDelayMs = 40L
        }
        var client = AccountClientInfo("Name-1", "Android 17", "arm64-v8a", "0.0.22")
        val account = YuyuAccount(
            service = server.service(),
            store = AccountStore(MemorySecretStore()),
            clientProvider = { client },
        )
        assertTrue(account.signIn { url -> server.approve(url) } is AccountStatus.SignedIn)

        // 模拟访问令牌已失效，PATCH 应自动刷新令牌并成功
        server.accessTokens.clear()
        val firstJob = async { account.syncClientMetadata() }
        delay(20L)
        client = client.copy(name = "Name-2")
        val secondJob = async { account.syncClientMetadata() }
        firstJob.await()
        secondJob.await()

        assertEquals(1, server.refreshes)
        assertEquals("Name-2", server.ownClientName)
        assertEquals("Name-2", server.patchPayloads.last()["name"])
    }

    @Test
    fun `AccountReading 解析 maxDevices 为 null 的无限设备额度`() {
        val raw = """{"account":{"id":"u1","email":"ada@example.com","name":"Ada","avatarUrl":null},"subscription":{"status":"none"},"plan":{"id":"free","name":"Free","maxDevices":null,"storageBytes":104857600},"usage":{"devices":9,"storageBytes":1024}}"""
        val reading = AccountReading.fromJson(
            com.anzhiyu.yuyucode.kit.core.YuyuJson.parseToJsonElement(raw),
            "https://www.kettu.test",
        )
        assertNotNull(reading)
        assertEquals(AccountPlan(id = "free", name = "Free", maxDevices = null, storageBytes = 104_857_600L), reading!!.account.plan)
        assertEquals(AccountUsage(devices = 9, storageBytes = 1024L), reading.account.usage)
    }

    @Test
    fun `relayToken backfills relayGroups into SignedInAccount when me omits relayGroups`() = runBlocking {
        val server = FakeAccountServer().apply {
            relayTokenGroupsJson = """["official","community"]"""
        }
        val account = YuyuAccount(
            service = server.service(),
            store = AccountStore(MemorySecretStore()),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
        )
        val signedIn = account.signIn { url -> server.approve(url) } as AccountStatus.SignedIn
        assertNull(signedIn.account.relayGroups)
        assertFalse(signedIn.account.hasOfficialRelayEntitlement)

        val token = account.relayToken()
        assertEquals(
            listOf(com.anzhiyu.yuyucode.kit.remote.RelayGroup.OFFICIAL, com.anzhiyu.yuyucode.kit.remote.RelayGroup.COMMUNITY),
            token.effectiveRelayGroups,
        )
        val updated = account.status.value as AccountStatus.SignedIn
        assertTrue(updated.account.hasOfficialRelayEntitlement)
        assertEquals(
            listOf(com.anzhiyu.yuyucode.kit.remote.RelayGroup.OFFICIAL, com.anzhiyu.yuyucode.kit.remote.RelayGroup.COMMUNITY),
            updated.account.relayGroups,
        )
    }

    @Test
    fun teamPageFollowsTheCurrentLanguage() {
        var language = "zh-CN"
        val account = YuyuAccount(
            service = FakeAccountServer().service(),
            store = AccountStore(MemorySecretStore()),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
            language = { language },
        )
        assertEquals("https://www.kettu.test/account/teams/", account.page("/account/teams/"))
        language = "en"
        assertEquals("https://www.kettu.test/en/account/teams/", account.page("/account/teams/"))
    }

    @Test
    fun `submitReport forwards Accept-Language from active language and account errors use structured codes`() = runBlocking {
        val server = FakeAccountServer()
        var currentLang = "zh-CN"
        val account = YuyuAccount(
            service = server.service(),
            store = AccountStore(MemorySecretStore()),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
            language = { currentLang },
        )
        assertTrue(account.signIn { url -> server.approve(url) } is AccountStatus.SignedIn)

        val validZip = byteArrayOf(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00)
        account.submitReport(validZip, "Chinese report", "0.2.0", "android 15")
        currentLang = "en"
        account.submitReport(validZip, "English report", "0.2.0", "android 15")
        assertEquals(listOf("zh-CN", "en"), server.reportAcceptLanguages)

        // Structured account exceptions carry stable codes and no hardcoded Chinese text.
        val cjkRegex = Regex("[\\u4e00-\\u9fff]")
        val notSignedIn = AccountNotSignedInException()
        assertEquals("not_signed_in", notSignedIn.code)
        assertFalse(cjkRegex.containsMatchIn(notSignedIn.message.orEmpty()))

        val cancelled = SignInCancelledException()
        assertEquals("sign_in_cancelled", cancelled.code)
        assertFalse(cjkRegex.containsMatchIn(cancelled.message.orEmpty()))

        val failingNet = AccountService(
            baseUrl = "https://www.kettu.test",
            fetcher = { throw java.io.IOException("network down") },
        )
        val netErr = assertThrows(AccountNetworkException::class.java) {
            runBlocking { failingNet.me("tok", "en") }
        }
        assertEquals("network_error", netErr.code)
        assertFalse(cjkRegex.containsMatchIn(netErr.message))

        val failingServer = AccountService(
            baseUrl = "https://www.kettu.test",
            fetcher = { AccountHttpResponse(statusCode = 502, body = "<html>bad gateway</html>".toByteArray()) },
        )
        val srvErr = assertThrows(AccountServiceException::class.java) {
            runBlocking { failingServer.me("tok", "en") }
        }
        assertEquals("server_error", srvErr.code)
        assertEquals("http_status", srvErr.reason)
        assertFalse(cjkRegex.containsMatchIn(srvErr.message))
    }

    @Test
    fun `token refresh and partial profile check preserve avatarUrl while explicit null clears it`() = runBlocking {
        val googleAvatar = "https://lh3.googleusercontent.com/a/ACg8ocPreserved=s96-c"
        val updatedAvatar = "https://www.kettu.test/api/v1/avatars/new.webp"
        var mePayload = """{"account":{"id":"account-g","email":"g@example.com","name":"Grace","avatarUrl":" $googleAvatar "},"subscription":{"status":"none"}}"""

        val secrets = MemorySecretStore()
        var refreshSeq = 0
        val service = AccountService(
            baseUrl = "https://www.kettu.test",
            fetcher = { req ->
                val path = URI(req.url).path
                when (path) {
                    "/api/oauth/token" -> {
                        refreshSeq += 1
                        AccountHttpResponse(
                            statusCode = 200,
                            body = """{"access_token":"at-$refreshSeq","token_type":"Bearer","expires_in":3600,"refresh_token":"rt-$refreshSeq"}"""
                                .toByteArray(Charsets.UTF_8),
                        )
                    }
                    "/api/v1/me" -> AccountHttpResponse(
                        statusCode = 200,
                        body = mePayload.toByteArray(Charsets.UTF_8),
                    )
                    else -> AccountHttpResponse(statusCode = 404, body = ByteArray(0))
                }
            },
        )
        val account = YuyuAccount(
            service = service,
            store = AccountStore(secrets),
            client = AccountClientInfo("Pixel", "Android 15", "arm64", "0.0.38"),
        )

        val signedIn = account.signIn { url ->
            val state = YuyuAccount.parseQueryParams(url)["state"]
            "${AccountService.DEFAULT_REDIRECT_URI}?code=ok&state=$state"
        } as AccountStatus.SignedIn
        assertEquals(googleAvatar, signedIn.account.profile.avatarUrl)

        // 1. Token refresh on a restarted instance preserves profile.avatarUrl.
        val restarted = YuyuAccount(
            service = service,
            store = AccountStore(secrets),
            client = AccountClientInfo("Pixel", "Android 15", "arm64", "0.0.38"),
            nowMs = { Long.MAX_VALUE / 2 },
        )
        assertNotNull(restarted.accessToken())
        assertEquals(googleAvatar, restarted.status.value.accountOrNull?.profile?.avatarUrl)
        assertEquals(googleAvatar, AccountStore(secrets).read()?.account?.profile?.avatarUrl)

        // 2. Partial `/api/v1/me` omitting `avatarUrl` (and `name`) must NOT clobber stored values.
        mePayload = """{"account":{"id":"account-g","email":"g@example.com"},"subscription":{"status":"active"}}"""
        val afterOmitted = restarted.check() as AccountStatus.SignedIn
        assertEquals(googleAvatar, afterOmitted.account.profile.avatarUrl)
        assertEquals("Grace", afterOmitted.account.profile.name)
        assertEquals("active", afterOmitted.account.subscription)

        // 3. Unparseable or non-HTTP `avatarUrl` must NOT clobber stored valid `avatarUrl`.
        mePayload = """{"account":{"id":"account-g","email":"g@example.com","name":"Grace","avatarUrl":"javascript:alert(1)"},"subscription":{"status":"active"}}"""
        val afterInvalidScheme = restarted.check() as AccountStatus.SignedIn
        assertEquals(googleAvatar, afterInvalidScheme.account.profile.avatarUrl)

        // 4. Valid updated relative `avatarUrl` updates cleanly.
        mePayload = """{"account":{"id":"account-g","email":"g@example.com","name":"Grace","avatarUrl":"/api/v1/avatars/new.webp"},"subscription":{"status":"active"}}"""
        val afterUpdate = restarted.check() as AccountStatus.SignedIn
        assertEquals(updatedAvatar, afterUpdate.account.profile.avatarUrl)

        // 5. Explicit `avatarUrl: null` clears the avatar as intended.
        mePayload = """{"account":{"id":"account-g","email":"g@example.com","name":null,"avatarUrl":null},"subscription":{"status":"active"}}"""
        val afterExplicitClear = restarted.check() as AccountStatus.SignedIn
        assertNull(afterExplicitClear.account.profile.avatarUrl)
        assertNull(afterExplicitClear.account.profile.name)
    }

    private companion object {
        const val ADDED_KEY = "inst_0123456789abcdef"
    }
}
