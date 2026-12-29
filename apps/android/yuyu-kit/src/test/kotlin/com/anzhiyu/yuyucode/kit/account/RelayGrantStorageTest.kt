package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.loadTestResourceJson
import com.anzhiyu.yuyucode.kit.remote.nodeToken
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

@OptIn(ExperimentalCoroutinesApi::class)
class RelayGrantStorageTest {
    private val start = 1_800_000_000_000L
    private val hour = 3_600_000L
    private var wall = start
    private var elapsed = hour
    private var boot: Int? = 7
    private val login = MemorySecretStore()
    private val cache = MemorySecretStore()
    private var writes = 0
    private var unavailable = false
    private var item = ""
    private val vault = object : SecretStore by cache {
        override fun write(secret: ByteArray, account: String) {
            if (unavailable) throw IOException()
            item = account
            writes++
            cache.write(secret, account)
        }

        override fun read(account: String): ByteArray? {
            if (unavailable) throw IOException()
            return cache.read(account)
        }
    }

    private fun seed(id: String = "reader", refresh: String = "first") {
        AccountStore(login).write(AccountStore.Stored(
            refreshToken = refresh,
            account = SignedInAccount(profile = AccountProfile(id, "test@example.com", "Tester"), subscription = "active"),
        ))
    }

    private fun service() = AccountService(
        nowMs = { wall },
        fetcher = AccountHttpFetcher { req ->
            when {
                req.url.endsWith("/api/oauth/token") -> AccountHttpResponse(200,
                    """{"access_token":"temporary","refresh_token":"second","expires_in":3600}""".toByteArray())
                req.url.endsWith("/api/oauth/revoke") -> AccountHttpResponse(200, "{}".toByteArray())
                req.url.endsWith("/api/v1/me") -> AccountHttpResponse(200,
                    """{"account":{"id":"other","email":"other@example.com"},"subscription":{"status":"active"}}""".toByteArray())
                else -> error("Unexpected account request")
            }
        },
    )

    private fun TestScope.account() = YuyuAccount(
        service(), AccountStore(login, relayVault = vault), AccountClientInfo("Phone", "Android", "arm64", "1"),
        nowMs = { wall }, dispatcher = StandardTestDispatcher(testScheduler),
    )

    private suspend fun grant(value: String = "kept"): RelayToken = AccountService(
        nowMs = { wall },
        fetcher = AccountHttpFetcher {
            val json = """{"token":"kr1.$value","expiresAt":${wall + hour},"validUntil":${wall + 12 * hour},"relayGroups":["community"]}"""
            AccountHttpResponse(200, json.toByteArray())
        },
    ).relayToken("temporary")

    private suspend fun TestScope.regions(
        owner: YuyuAccount = account(),
        exchange: suspend () -> RelayToken = { throw IOException() },
    ): RelayRegionService = RelayRegionService(
        accessToken = { null },
        exchangeRelayToken = exchange,
        fetcher = AccountHttpFetcher { AccountHttpResponse(503, byteArrayOf()) },
        nowMs = { wall },
        elapsedMs = { elapsed },
        bootId = { boot },
        rdAccount = { (owner.status.value as? AccountStatus.SignedIn)?.account?.profile?.id },
        accountSession = { owner.sessionGeneration },
        relayAccount = owner,
        dispatcher = StandardTestDispatcher(testScheduler),
    ).also {
        it.setActive(true)
        runCurrent()
    }

    private fun advance(ms: Long) {
        wall += ms
        elapsed += ms
    }

    @Test
    fun restartAndPendingRenewalDoNotBlockTheDial() = runTest {
        seed()
        val first = regions { grant() }
        assertEquals("kr1.kept", first.token())
        first.close()
        assertTrue(writes > 0)
        assertFalse(cache.read(item)!!.decodeToString().contains("temporary"))
        advance(hour)
        val pending = CompletableDeferred<RelayToken>()
        var calls = 0
        val reopened = regions { calls++; pending.await() }
        try {
            val dial = async { reopened.token() }
            runCurrent()
            assertTrue(dial.isCompleted)
            assertEquals("kr1.kept", dial.await())
            assertEquals("kr1.kept", reopened.token())
            runCurrent()
            assertEquals(1, calls)
            pending.complete(grant("new"))
            runCurrent()
            assertEquals("kr1.new", reopened.token())
        } finally {
            reopened.close()
        }
        val again = regions()
        assertEquals("kr1.new", again.token())
        advance(12 * hour)
        assertNull(again.token())
        assertNull(cache.read(item))
        again.close()
    }

    @Test
    fun aRefusalOrSignOutSupersedesAnExchangeInProgress() = runTest {
        for (leaving in listOf(false, true)) {
            seed()
            val owner = account()
            val pending = CompletableDeferred<RelayToken>()
            var calls = 0
            val active = regions(owner) {
                when (++calls) {
                    1 -> grant()
                    2 -> pending.await()
                    else -> throw IOException()
                }
            }
            assertEquals("kr1.kept", active.token())
            advance(hour)
            val dialing = async { active.token() }
            runCurrent()
            assertTrue(dialing.isCompleted)
            assertEquals("kr1.kept", dialing.await())
            assertEquals(2, calls)
            if (leaving) owner.signOut() else assertNull(active.token("kr1.kept"))
            assertNull(cache.read(item))
            pending.complete(grant("late"))
            runCurrent()
            assertNull(cache.read(item))
            assertNull(active.token())
            active.close()
        }
    }

    @Test
    fun lateRenewalCannotReplaceTheNextAccountsSavedGrant() = runTest {
        seed()
        val owner = account()
        val pending = CompletableDeferred<RelayToken>()
        var calls = 0
        val active = regions(owner) {
            when (++calls) {
                1 -> grant()
                2 -> pending.await()
                3 -> grant("replacement")
                else -> throw IOException()
            }
        }
        try {
            assertEquals("kr1.kept", active.token())
            advance(hour)
            val dialing = async { active.token() }
            runCurrent()
            assertTrue(dialing.isCompleted)
            assertEquals("kr1.kept", dialing.await())
            assertEquals(2, calls)
            val late = grant("late")

            owner.signOut()
            assertNull(cache.read(item))
            active.setActive(false)
            val signedIn = owner.signIn { url ->
                val state = YuyuAccount.parseQueryParams(url).getValue("state")
                "${AccountService.DEFAULT_REDIRECT_URI}?code=ok&state=$state"
            }
            assertEquals("other", (signedIn as AccountStatus.SignedIn).account.profile.id)
            active.setActive(true)
            assertEquals("kr1.replacement", active.token())
            val saved = checkNotNull(cache.read(item))
            val written = writes

            pending.complete(late)
            runCurrent()
            assertEquals(written, writes)
            assertTrue(saved.contentEquals(cache.read(item)))
            assertEquals("kr1.replacement", active.token())
        } finally {
            active.close()
        }
        val reopened = regions()
        try {
            assertEquals("kr1.replacement", reopened.token())
        } finally {
            reopened.close()
        }
    }

    @Test
    fun bindToOneLoginAndFollowOnlyItsRefreshRotation() = runTest {
        seed()
        val owner = account()
        val first = regions(owner) { grant() }
        assertEquals("kr1.kept", first.token())
        owner.accessToken(null)
        first.close()
        val again = regions()
        assertEquals("kr1.kept", again.token())
        again.close()
        for ((id, refresh) in listOf("other" to "second", "reader" to "replacement")) {
            seed(id, refresh)
            val other = regions()
            assertNull(other.token())
            assertNull(cache.read(item))
            other.close()
            if (id == "other") {
                seed()
                val original = regions { grant() }
                assertEquals("kr1.kept", original.token())
                original.close()
            }
        }
    }

    @Test
    fun wallChangesCannotInvalidateOrProlongAnOrdinaryGrant() = runTest {
        for (shift in listOf(-60_000L, -6 * hour, 26 * hour)) {
            seed()
            val first = regions { grant() }
            assertEquals("kr1.kept", first.token())
            first.close()
            wall += shift
            val restored = regions()
            assertEquals("kr1.kept", restored.token())
            assertTrue(cache.read(item) != null)
            elapsed += 3 * hour
            assertEquals("kr1.kept", restored.token())
            elapsed += 9 * hour
            assertNull(restored.token())
            restored.close()
            wall = start
        }
        var calls = 0
        val held = regions { if (++calls == 1) grant() else throw IOException() }
        assertEquals("kr1.kept", held.token())
        elapsed += 13 * hour
        assertNull(held.token())
        assertNull(cache.read(item))
        held.close()
    }

    @Test
    fun aRebootWithoutBootCountCannotMakeTheGrantYoungerWhenUptimeCatchesUp() = runTest {
        boot = null
        seed()
        val first = regions { grant() }
        assertEquals("kr1.kept", first.token())
        first.close()
        wall += 11 * hour
        elapsed = 60_000L
        val again = regions()
        assertEquals("kr1.kept", again.token())
        again.close()
        wall -= 2 * hour
        elapsed += hour
        val reopened = regions()
        try {
            assertNull(reopened.token())
            assertNull(cache.read(item))
        } finally {
            reopened.close()
        }
    }

    @Test
    fun aRebootKeepsTheGrantAndRefreshesWithoutWaitingForTheAccountService() = runTest {
        for (change in listOf(5 * 60_000L, -hour)) {
            seed()
            val first = regions { grant() }
            assertEquals("kr1.kept", first.token())
            first.close()
            wall += change
            boot = checkNotNull(boot) + 1
            elapsed = if (change > 0) elapsed + hour else 0
            val renewal = CompletableDeferred<RelayToken>()
            var calls = 0
            val again = regions { calls++; renewal.await() }
            try {
                val dial = async { again.token() }
                runCurrent()
                assertTrue(dial.isCompleted)
                assertEquals("kr1.kept", dial.await())
                assertEquals(1, calls)
                assertTrue(cache.read(item) != null)
            } finally {
                renewal.cancel()
                again.close()
                cache.delete(item)
            }
        }
    }

    @Test
    fun coldStartChecksTheNodeAndARefusalRemovesOnlyThatNode() = runTest {
        seed()
        val catalog = loadTestResourceJson("node-vectors.json")
        val lists = checkNotNull(catalog.obj("lists"))
        val key = checkNotNull(catalog.obj("key"))
        val main = checkNotNull(lists.str("main"))
        val file = java.nio.file.Files.createTempDirectory("relay").toFile()
        val storage = file.resolve("regions.json")
        val near = nodeToken("gz-1")
        val far = nodeToken("jp-1")
        val answer = """{"token":"kr1.main","expiresAt":${start + hour},"validUntil":${start + 6 * hour},
            "relayGroups":["community","official"],"nodeTokens":{
            "gz-1":{"token":"$near","expiresAt":${start + hour},"validUntil":${start + 12 * hour}},
            "jp-1":{"token":"$far","expiresAt":${start + hour},"validUntil":${start + 4 * hour}}}}"""
        var online = true
        suspend fun open(): RelayRegionService {
            val owner = account()
            return RelayRegionService(
                main = main,
                file = storage,
                keys = mapOf(checkNotNull(key.str("id")) to checkNotNull(key.str("publicKey"))),
                nowMs = { wall }, elapsedMs = { elapsed }, dispatcher = StandardTestDispatcher(testScheduler),
                relayAccount = owner, rdAccount = { "reader" }, accountSession = { owner.sessionGeneration },
                accessToken = { null }, pinger = { 10 },
                exchangeRelayToken = {
                    if (!online) throw IOException()
                    AccountService(nowMs = { wall }, fetcher = AccountHttpFetcher {
                        AccountHttpResponse(200, answer.toByteArray())
                    }).relayToken("temporary")
                },
                fetcher = AccountHttpFetcher { request ->
                    if (!online) throw IOException()
                    val body = when (request.url) {
                        main + Relay.INFO_PATH -> """{"relay":"yuyu","features":["relay-tokens","regions"]}"""
                        main + Relay.REGIONS_PATH -> checkNotNull(lists.obj("response")).toString()
                        else -> "{}"
                    }
                    AccountHttpResponse(200, body.toByteArray())
                },
            ).also {
                it.setActive(true)
                runCurrent()
            }
        }
        try {
            val first = open()
            first.setForeground(true)
            runCurrent()
            val regions = first.snapshot().regions.associateBy { it.id }
            val a = regions.getValue("gz-1").endpoint
            val b = regions.getValue("jp-1").endpoint
            first.close()
            assertFalse(storage.readText().contains(near))
            online = false
            advance(2 * hour)
            val again = open()
            assertEquals(near, again.authorizedForDial(a)?.token)
            assertEquals(far, again.authorizedForDial(b)?.token)
            again.refusedNodeToken(a.origin, near)
            runCurrent()
            again.close()
            val last = open()
            assertNull(last.authorizedForDial(a))
            assertEquals(far, last.authorizedForDial(b)?.token)
            last.close()
            val swapped = checkNotNull(cache.read(item)).decodeToString().replace(far, near)
            cache.write(swapped.encodeToByteArray(), item)
            val damaged = open()
            assertNull(damaged.authorizedForDial(b))
            assertEquals("kr1.main", damaged.token())
            damaged.close()
        } finally {
            file.deleteRecursively()
        }
    }

    @Test
    fun aFreshExchangeUsesTheServerClockEvenIfThePhoneStartedWithTheWrongTime() = runTest {
        val date = DateTimeFormatter.RFC_1123_DATE_TIME.format(Instant.ofEpochMilli(start).atZone(ZoneOffset.UTC))
        for (offset in listOf(2 * hour, -2 * hour, 180_000L, -180_000L)) {
            seed()
            wall = start + offset
            val expires = start + hour
            val end = start + 12 * hour
            val json = """{"token":"kr1.main","expiresAt":$expires,"validUntil":$end,"nodeTokens":{
                "near":{"token":"${nodeToken("near")}","expiresAt":$expires,"validUntil":$expires}}}"""
            var calls = 0
            val service = AccountService(nowMs = { wall }, fetcher = AccountHttpFetcher {
                if (++calls > 1) throw IOException()
                AccountHttpResponse(200, json.toByteArray(), mapOf("Date" to date))
            })
            val first = regions { service.relayToken("temporary") }
            assertEquals("kr1.main", first.token())
            assertEquals("kr1.main", first.token())
            runCurrent()
            assertEquals(1, calls)
            first.close()
            val reopened = regions { service.relayToken("temporary") }
            advance(50 * 60_000L - 1)
            assertEquals("kr1.main", reopened.token())
            runCurrent()
            assertEquals(1, calls)
            advance(1)
            assertEquals("kr1.main", reopened.token())
            runCurrent()
            assertEquals(2, calls)
            advance(11 * hour + 10 * 60_000L)
            assertNull(reopened.token())
            reopened.close()
            cache.delete(item)
        }
    }

    @Test
    fun anUnreadableGrantIsRetriedAfterUnlockWithoutAnotherSignIn() = runTest {
        seed()
        val first = regions { grant() }
        assertEquals("kr1.kept", first.token())
        first.close()
        unavailable = true
        val reopened = regions()
        assertNull(reopened.token())
        unavailable = false
        advance(5_000L)
        reopened.setActive(true)
        runCurrent()
        assertEquals("kr1.kept", reopened.token())
        reopened.close()
    }

    @Test
    fun aBrokenVaultLeavesTheCurrentGrantUsableOnlyInMemory() = runTest {
        seed()
        unavailable = true
        var calls = 0
        val active = regions { if (++calls == 1) grant() else throw IOException() }
        assertEquals("kr1.kept", active.token())
        advance(2 * hour)
        assertEquals("kr1.kept", active.token())
        runCurrent()
        assertTrue(calls > 1)
        assertEquals("kr1.kept", active.token())
        active.close()
        unavailable = false
        val again = regions()
        assertNull(again.token())
        again.close()
    }
}
