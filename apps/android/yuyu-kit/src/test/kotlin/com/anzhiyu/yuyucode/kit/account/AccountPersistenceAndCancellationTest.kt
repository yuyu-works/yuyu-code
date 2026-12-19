package com.anzhiyu.yuyucode.kit.account

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * 针对“后退退出后台 / 更新重启后掉登录”问题的回归单测：
 * 1. 调用方在 Refresh Token 轮转中途被取消，后台刷新仍须完成并落盘新 refreshToken，
 *    避免下次重启提交旧令牌触发服务端 `refresh_token_reused` 吊销家族；
 * 2. 密钥库偶发瞬态写入失败时自动重试，确保轮转后的新 refreshToken 不会丢盘。
 */
class AccountPersistenceAndCancellationTest {

    private class MemorySecretStore(
        private val failFirstWrites: Int = 0,
    ) : SecretStore {
        private val data = ConcurrentHashMap<String, ByteArray>()
        private val writeAttempts = AtomicInteger(0)

        override fun read(account: String): ByteArray? = data[account]?.copyOf()

        override fun add(secret: ByteArray, account: String): ByteArray {
            val prev = data.putIfAbsent(account, secret.copyOf())
            return (prev ?: secret).copyOf()
        }

        override fun write(secret: ByteArray, account: String) {
            if (writeAttempts.incrementAndGet() <= failFirstWrites) {
                throw IOException("Simulated transient AndroidKeyStore failure")
            }
            data[account] = secret.copyOf()
        }

        override fun delete(account: String) {
            data.remove(account)
        }
    }

    private fun seedAccountStore(secretStore: SecretStore, refreshToken: String): AccountStore {
        val accountStore = AccountStore(secretStore)
        accountStore.write(
            AccountStore.Stored(
                refreshToken = refreshToken,
                account = SignedInAccount(
                    profile = AccountProfile(id = "u_1", email = "user@kettu.sh", name = "Tester"),
                    subscription = "active",
                ),
            ),
        )
        return accountStore
    }

    @Test
    fun `cancelling during prepare discards only that reservation`() = runBlocking {
        cancelDelegation(duringDelivery = false)
    }

    @Test
    fun `cancelling during deliver cannot revoke or discard a possibly installed grant`() = runBlocking {
        cancelDelegation(duringDelivery = true)
    }

    private suspend fun cancelDelegation(duringDelivery: Boolean) = kotlinx.coroutines.coroutineScope {
        val started = CompletableDeferred<Unit>()
        val response = CompletableDeferred<Unit>()
        val actions = mutableListOf<String>()
        val ticket = "T".repeat(43)
        val service = AccountService(
            baseUrl = "https://account.invalid",
            fetcher = { request ->
                fun ok(body: String) = AccountHttpResponse(200, body.toByteArray())
                when {
                    request.url.endsWith("/api/oauth/token") ->
                        ok("""{"access_token":"test","refresh_token":"rotated","expires_in":900}""")
                    request.url.endsWith("/prepare") -> {
                        actions += "prepare"
                        if (!duringDelivery) {
                            started.complete(Unit)
                            response.await()
                        }
                        ok("""{"familyId":"00000000-0000-4000-8000-000000000001","ticket":"$ticket","account":{"id":"u_1","email":"a@example.invalid"},"subscription":{"status":"active"}}""")
                    }
                    request.url.endsWith("/handoff") && "discard" in request.body!!.decodeToString() -> {
                        actions += "discard"
                        AccountHttpResponse(204, byteArrayOf())
                    }
                    request.url.endsWith("/handoff") -> {
                        actions += "deliver"
                        started.complete(Unit)
                        response.await()
                        ok("""{"refresh_token":"ycr_${"R".repeat(43)}"}""")
                    }
                    else -> {
                        actions += "unexpected"
                        error("Unexpected request")
                    }
                }
            },
        )
        val store = seedAccountStore(MemorySecretStore(), refreshToken = "initial")
        val account = YuyuAccount(service, store, AccountClientInfo("Phone", "Android", "arm64", "1"))
        val caller = launch {
            account.delegateDaemon(DaemonClientInfo("Computer", "linux", "arm64", "1").apply {
                verifiedHostId = "a".repeat(32)
            })
            error("Cancelled delegation escaped to the caller")
        }
        kotlinx.coroutines.withTimeout(5_000) { started.await() }
        caller.cancel()
        response.complete(Unit)
        caller.join()
        assertEquals(listOf("prepare", if (duringDelivery) "deliver" else "discard"), actions)
        assertEquals("rotated", store.read()?.refreshToken)
    }

    @Test
    fun `caller cancellation mid-refresh still persists rotated refresh token`() = runBlocking {
        val secretStore = MemorySecretStore()
        val accountStore = seedAccountStore(secretStore, refreshToken = "rt_1")

        var currentValidRefresh = "rt_1"
        val usedRefreshTokens = HashSet<String>()
        val refreshStarted = CompletableDeferred<Unit>()
        val allowRefreshFinish = CompletableDeferred<Unit>()
        var refreshSeq = 1

        val service = AccountService(
            baseUrl = "https://account.test",
            fetcher = AccountHttpFetcher { req ->
                val bodyStr = req.body?.toString(Charsets.UTF_8).orEmpty()
                if (req.url.endsWith("/api/oauth/token") && bodyStr.contains("grant_type=refresh_token")) {
                    val sentRt = bodyStr.substringAfter("refresh_token=").substringBefore('&')
                    if (sentRt == "rt_1") {
                        refreshStarted.complete(Unit)
                        allowRefreshFinish.await()
                    }
                    if (sentRt in usedRefreshTokens || sentRt != currentValidRefresh) {
                        return@AccountHttpFetcher AccountHttpResponse(
                            statusCode = 400,
                            body = """{"error":"invalid_grant","reason":"refresh_token_reused","error_description":"Reused"}""".toByteArray(),
                        )
                    }
                    usedRefreshTokens.add(sentRt)
                    refreshSeq += 1
                    val nextRt = "rt_$refreshSeq"
                    currentValidRefresh = nextRt
                    return@AccountHttpFetcher AccountHttpResponse(
                        statusCode = 200,
                        body = """{"access_token":"at_$refreshSeq","refresh_token":"$nextRt","expires_in":900}""".toByteArray(),
                    )
                }
                AccountHttpResponse(statusCode = 404, body = ByteArray(0))
            },
        )

        val account = YuyuAccount(
            service = service,
            store = accountStore,
            client = AccountClientInfo(name = "Pixel", os = "Android 16", arch = "arm64", version = "0.0.6"),
        )

        // 1. 模拟 Compose 页面协程发起访问令牌刷新，在服务端处理中途被用户按返回键取消
        val callerJob = launch {
            account.accessToken()
        }
        refreshStarted.await()
        callerJob.cancel()
        callerJob.join()

        // 2. 服务端响应返回，后台独立刷新任务必须完整落地 rt_2
        allowRefreshFinish.complete(Unit)
        delay(120)

        assertEquals("rt_2", accountStore.read()?.refreshToken, "调用方取消后新刷新令牌仍必须落盘")
        assertTrue(account.status.value is AccountStatus.SignedIn)

        // 3. 模拟 App 被系统杀后台/覆盖更新后冷启动新 YuyuAccount 实例，再次刷新绝不触发 refresh_token_reused
        val restarted = YuyuAccount(
            service = service,
            store = AccountStore(secretStore),
            client = AccountClientInfo(name = "Pixel", os = "Android 16", arch = "arm64", version = "0.0.6"),
        )
        assertTrue(restarted.status.value is AccountStatus.SignedIn)
        val freshToken = restarted.accessToken()
        assertEquals("at_3", freshToken)
        assertEquals("rt_3", AccountStore(secretStore).read()?.refreshToken)
        assertTrue(restarted.status.value is AccountStatus.SignedIn)
    }

    @Test
    fun `a caller asking again as soon as a refresh ends gets a new one`() = runBlocking {
        for (failing in listOf(false, true)) {
            val answer = CompletableDeferred<Unit>()
            val refreshes = AtomicInteger(0)
            val service = AccountService(
                baseUrl = "https://account.test",
                fetcher = AccountHttpFetcher {
                    answer.await()
                    val count = refreshes.incrementAndGet()
                    if (failing && count == 1) {
                        AccountHttpResponse(statusCode = 503, body = ByteArray(0))
                    } else {
                        AccountHttpResponse(
                            statusCode = 200,
                            body = """{"access_token":"at_$count","refresh_token":"rt_$count","expires_in":900}""".toByteArray(),
                        )
                    }
                },
            )
            val account = YuyuAccount(
                service = service,
                store = seedAccountStore(MemorySecretStore(), refreshToken = "rt_0"),
                client = AccountClientInfo(name = "Pixel", os = "Android 16", arch = "arm64", version = "0.0.6"),
            )

            // Unconfined goes on inside the very call that ends the refresh, the earliest anyone can ask.
            val tokens = async(Dispatchers.Unconfined) {
                val first = account.accessToken()
                listOf(first, account.accessToken(refused = first))
            }
            answer.complete(Unit)

            val first = if (failing) null else "at_1"
            assertEquals(listOf(first, "at_2"), withTimeout(5_000L) { tokens.await() })
        }
    }

    /** Keeps the write of a renamed account waiting until a later change is kept, or half a second. */
    private class SlowRenameStore(private val inner: SecretStore) : SecretStore by inner {
        val renaming = CountDownLatch(1)
        private val later = CountDownLatch(1)

        override fun write(secret: ByteArray, account: String) {
            if (renaming.count > 0 && "Renamed" in secret.decodeToString()) {
                renaming.countDown()
                later.await(500, TimeUnit.MILLISECONDS)
                inner.write(secret, account)
            } else {
                inner.write(secret, account)
                if (renaming.count == 0L) later.countDown()
            }
        }

        override fun delete(account: String) {
            inner.delete(account)
            if (renaming.count == 0L) later.countDown()
        }
    }

    private suspend fun keptAfter(change: suspend (YuyuAccount) -> Unit): AccountStore.Stored? = coroutineScope {
        val refreshes = AtomicInteger(0)
        val service = AccountService(
            baseUrl = "https://account.test",
            fetcher = AccountHttpFetcher { req ->
                when {
                    req.url.endsWith("/api/oauth/token") -> {
                        val count = refreshes.incrementAndGet()
                        AccountHttpResponse(
                            statusCode = 200,
                            body = """{"access_token":"at_$count","refresh_token":"rt_$count","expires_in":900}""".toByteArray(),
                        )
                    }
                    req.url.endsWith("/api/v1/me") -> AccountHttpResponse(
                        statusCode = 200,
                        body = """{"account":{"id":"u_1","email":"user@kettu.sh","name":"Renamed"},"subscription":{"status":"active"}}""".toByteArray(),
                    )
                    else -> AccountHttpResponse(statusCode = 404, body = ByteArray(0))
                }
            },
        )
        val secrets = SlowRenameStore(MemorySecretStore())
        val store = seedAccountStore(secrets, refreshToken = "rt_0")
        val account = YuyuAccount(
            service = service,
            store = store,
            client = AccountClientInfo(name = "Pixel", os = "Android 16", arch = "arm64", version = "0.0.6"),
        )
        val checking = launch(Dispatchers.Default) { account.check() }
        assertTrue(withContext(Dispatchers.IO) { secrets.renaming.await(5, TimeUnit.SECONDS) })
        change(account)
        checking.join()
        store.read()
    }

    @Test
    fun `a renewed sign-in is not written over by the account read before it`() = runBlocking {
        val kept = keptAfter { assertEquals("at_2", it.accessToken(refused = "at_1")) }
        assertEquals("rt_2", kept?.refreshToken)
        assertEquals("Renamed", kept?.account?.profile?.name)
    }

    @Test
    fun `an account read before signing out is not kept after it`() = runBlocking {
        assertNull(keptAfter { it.signOut() })
    }

    /** The refresh tokens the service has revoked a while after the page that signed out went away. */
    private suspend fun revokedAfterLeaving(whileRevoking: Boolean): List<String> = coroutineScope {
        val asked = CompletableDeferred<Unit>()
        val answer = CompletableDeferred<Unit>()
        val revoked = CopyOnWriteArrayList<String>()
        val service = AccountService(
            baseUrl = "https://account.test",
            fetcher = AccountHttpFetcher { req ->
                assertTrue(req.url.endsWith("/api/oauth/revoke"))
                asked.complete(Unit)
                answer.await()
                revoked.add(req.body!!.decodeToString().substringAfter("token=").substringBefore('&'))
                AccountHttpResponse(statusCode = 200, body = ByteArray(0))
            },
        )
        val leaving = CompletableDeferred<Job>()
        val secrets = MemorySecretStore()
        val removed = object : SecretStore by secrets {
            override fun delete(account: String) {
                secrets.delete(account)
                if (!whileRevoking) runBlocking { leaving.await().cancel() }
            }
        }
        val store = seedAccountStore(removed, refreshToken = "rt_1")
        val account = YuyuAccount(
            service = service,
            store = store,
            client = AccountClientInfo(name = "Pixel", os = "Android 16", arch = "arm64", version = "0.0.6"),
        )
        val page = launch(Dispatchers.Default) { account.signOut() }
        leaving.complete(page)
        if (whileRevoking) {
            withTimeout(5_000) { asked.await() }
            page.cancel()
        }
        withTimeout(5_000) { page.join() }
        answer.complete(Unit)
        assertEquals(AccountStatus.PlainSignedOut, account.status.value)
        assertNull(store.read())
        withTimeoutOrNull(5_000) { while (revoked.isEmpty()) delay(10) }
        revoked
    }

    @Test
    fun `leaving the page while signing out still revokes the token`() = runBlocking {
        assertEquals(listOf("rt_1"), revokedAfterLeaving(whileRevoking = true))
    }

    @Test
    fun `leaving the page before the service is asked still revokes the token`() = runBlocking {
        assertEquals(listOf("rt_1"), revokedAfterLeaving(whileRevoking = false))
    }

    @Test
    fun `transient secure store write failure retries and keeps rotated token`() = runBlocking {
        // 前 1 次种子写入成功，模拟第 2 次写入（刷新落盘）先瞬态失败一次再成功
        val secretStore = MemorySecretStore(failFirstWrites = 0)
        seedAccountStore(secretStore, refreshToken = "rt_init")

        val flakyStore = object : SecretStore {
            private var failCount = 1
            override fun read(account: String): ByteArray? = secretStore.read(account)
            override fun add(secret: ByteArray, account: String): ByteArray = secretStore.add(secret, account)
            override fun write(secret: ByteArray, account: String) {
                if (failCount > 0) {
                    failCount--
                    throw IOException("Transient keystore glitch")
                }
                secretStore.write(secret, account)
            }
            override fun delete(account: String) = secretStore.delete(account)
        }

        val service = AccountService(
            baseUrl = "https://account.test",
            fetcher = AccountHttpFetcher {
                AccountHttpResponse(
                    statusCode = 200,
                    body = """{"access_token":"at_new","refresh_token":"rt_new","expires_in":900}""".toByteArray(),
                )
            },
        )
        val account = YuyuAccount(
            service = service,
            store = AccountStore(flakyStore),
            client = AccountClientInfo(name = "Pixel", os = "Android 16", arch = "arm64", version = "0.0.6"),
        )

        val token = account.accessToken()
        assertEquals("at_new", token)
        assertEquals("rt_new", AccountStore(secretStore).read()?.refreshToken)
    }

    @Test
    fun `signOut during in-flight refresh stays signed out and revokes newly rotated token`() = runBlocking {
        val secretStore = MemorySecretStore()
        val accountStore = seedAccountStore(secretStore, refreshToken = "rt_before_logout")

        val refreshStarted = CompletableDeferred<Unit>()
        val allowRefreshFinish = CompletableDeferred<Unit>()
        val revokedTokens = CopyOnWriteArrayList<String>()

        val service = AccountService(
            baseUrl = "https://account.test",
            fetcher = AccountHttpFetcher { req ->
                val bodyStr = req.body?.toString(Charsets.UTF_8).orEmpty()
                when {
                    req.url.endsWith("/api/oauth/token") -> {
                        refreshStarted.complete(Unit)
                        allowRefreshFinish.await()
                        AccountHttpResponse(
                            statusCode = 200,
                            body = """{"access_token":"at_after","refresh_token":"rt_after","expires_in":900}""".toByteArray(),
                        )
                    }
                    req.url.endsWith("/api/oauth/revoke") -> {
                        val tok = bodyStr.substringAfter("token=").substringBefore('&')
                        revokedTokens.add(tok)
                        AccountHttpResponse(statusCode = 200, body = ByteArray(0))
                    }
                    else -> AccountHttpResponse(statusCode = 404, body = ByteArray(0))
                }
            },
        )

        val account = YuyuAccount(
            service = service,
            store = accountStore,
            client = AccountClientInfo(name = "Pixel", os = "Android 16", arch = "arm64", version = "0.0.6"),
        )

        val refreshCaller = launch { account.accessToken() }
        refreshStarted.await()

        // 在途刷新尚未返回时用户主动退出登录：必须立刻切为 SignedOut 并清空本地凭据
        account.signOut()
        assertTrue(account.status.value is AccountStatus.SignedOut)
        assertNull(accountStore.read())

        // 放行在途旧刷新响应：绝不能回写新令牌覆盖登出态，且须自动吊销新换出的 rt_after
        allowRefreshFinish.complete(Unit)
        refreshCaller.join()
        delay(120)

        assertTrue(account.status.value is AccountStatus.SignedOut)
        assertNull(accountStore.read())
        assertTrue("rt_after" in revokedTokens, "登出后在途刷新返回的新令牌必须被自动吊销")
    }

    @Test
    fun `relay region service reuses valid relay token without calling accessToken and isolates across sign-out`() = runBlocking {
        var now = 1_000_000L
        val accessCalls = AtomicInteger(0)
        val exchangeStarted = CompletableDeferred<Unit>()
        val allowExchangeFinish = CompletableDeferred<Unit>()
        val exchangeCalls = AtomicInteger(0)

        val service = RelayRegionService(
            main = "https://relay.test",
            accessToken = {
                accessCalls.incrementAndGet()
                "oauth_access_1"
            },
            exchangeRelayToken = {
                val n = exchangeCalls.incrementAndGet()
                if (n == 2) {
                    exchangeStarted.complete(Unit)
                    allowExchangeFinish.await()
                }
                RelayToken(token = "relay_tok_$n", expiresAtMs = now + 60 * 60_000L)
            },
            fetcher = AccountHttpFetcher { req ->
                if (req.url.endsWith(Relay.INFO_PATH)) {
                    AccountHttpResponse(
                        statusCode = 200,
                        body = """{"relay":"kettu","features":["relay-tokens","regions"]}""".toByteArray(),
                    )
                } else {
                    AccountHttpResponse(statusCode = 404, body = ByteArray(0))
                }
            },
            nowMs = { now },
        )

        try {
            service.setActive(true)
            // 1. 首次获取换签 relay_tok_1（不需要先无条件触发 accessToken）
            assertEquals("relay_tok_1", service.token())
            assertEquals(0, accessCalls.get(), "已有/可换签短期中继令牌时不应额外调用 accessToken")

            // 2. 中继令牌仍在有效期内再次调用 token()，直接命中本地缓存，零额外换签、零 OAuth 调用
            assertEquals("relay_tok_1", service.token())
            assertEquals(1, exchangeCalls.get())
            assertEquals(0, accessCalls.get())

            // 3. 模拟被拒后发起第 2 次换签，中途登出再重新激活新账号：旧代数换签结果必须被丢弃
            val staleJob = launch { service.token(refused = "relay_tok_1") }
            exchangeStarted.await()
            service.setActive(false)
            service.setActive(true)
            allowExchangeFinish.complete(Unit)
            staleJob.join()

            // 新账号不应拿到旧账号那次在途换签的 relay_tok_2，必须重新换签 relay_tok_3
            assertEquals("relay_tok_3", service.token())
        } finally {
            service.close()
        }
    }
}
