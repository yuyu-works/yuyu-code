package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountClientInfo
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountServiceException
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.io.IOException
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

@OptIn(ExperimentalCoroutinesApi::class)
class RelayRenewalTest {
    private val hour = 3_600_000L
    private var wall = 1_800_000_000_000L
    private var elapsed = 500_000L

    private fun issue(token: String) = RelayToken(token, wall + hour, validUntilMs = wall + 12 * hour)

    private suspend fun TestScope.regions(
        owner: YuyuAccount? = null,
        session: () -> Long = { owner?.sessionGeneration ?: 0L },
        exchange: suspend () -> RelayToken,
    ) =
        RelayRegionService(
            accessToken = { null }, exchangeRelayToken = exchange,
            relayAccount = owner, rdAccount = { owner?.status?.value?.accountOrNull?.profile?.id },
            accountSession = session,
            fetcher = AccountHttpFetcher { AccountHttpResponse(503, byteArrayOf()) },
            nowMs = { wall }, elapsedMs = { elapsed }, dispatcher = StandardTestDispatcher(testScheduler),
        ).also { it.setActive(true) }

    private fun advance(ms: Long) {
        elapsed += ms
        wall += ms
    }

    @Test
    fun aFreshGrantAlreadyInItsRenewalWindowStillWaitsOneMinute() = runTest {
        var calls = 0
        val service = regions {
            issue("kr1." + ++calls).copy(expiresAtMs = wall + 90_000L)
        }
        try {
            assertEquals("kr1.1", service.token())
            repeat(3) {
                assertEquals("kr1.1", service.token())
                runCurrent()
            }
            assertEquals(1, calls)
            advance(59_999L)
            service.token()
            runCurrent()
            assertEquals(1, calls)
            advance(1L)
            service.token()
            runCurrent()
            assertEquals(2, calls)
            assertEquals("kr1.2", service.token())
        } finally {
            service.close()
        }
    }

    @Test
    fun repeatedFailuresDoubleTheDelayOnElapsedTimeUntilTenMinutes() = runTest {
        var calls = 0
        val service = regions { if (++calls == 1) issue("kr1.kept") else throw IOException() }
        try {
            assertEquals("kr1.kept", service.token())
            advance(hour)
            var expected = 1
            for (minutes in listOf(1, 2, 4, 8, 10, 10)) {
                assertEquals("kr1.kept", service.token())
                runCurrent()
                assertEquals(++expected, calls)
                elapsed += minutes * 60_000L - 1L
                wall += if (expected % 2 == 0) 4 * hour else -4 * hour
                assertEquals("kr1.kept", service.token())
                runCurrent()
                assertEquals(expected, calls)
                elapsed++
            }
            service.token()
            runCurrent()
            assertEquals(expected + 1, calls)
        } finally {
            service.close()
        }
    }

    @Test
    fun retryAfterUsesTheAccountResponseClockAndMayLastLongerThanLocalBackoff() = runTest {
        fun date(ms: Long) = DateTimeFormatter.RFC_1123_DATE_TIME.format(Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC))
        for (useDate in listOf(false, true)) {
            var calls = 0
            val client = AccountService(nowMs = { wall }, fetcher = AccountHttpFetcher {
                val server = wall - 2L * hour
                AccountHttpResponse(429, byteArrayOf(), mapOf(
                    "dAtE" to date(server), "retry-after" to if (useDate) date(server + 720_000L) else "720",
                ))
            })
            val service = regions { if (++calls == 1) issue("kr1.kept") else client.relayToken("test") }
            try {
                assertEquals("kr1.kept", service.token())
                advance(hour)
                service.token()
                runCurrent()
                assertEquals(2, calls)
                advance(719_999L)
                service.token()
                runCurrent()
                assertEquals(2, calls)
                advance(1L)
                service.token()
                runCurrent()
                assertEquals(3, calls)
            } finally {
                service.close()
            }
        }
    }

    @Test
    fun recoveryAndManualRetryGetOneImmediateAttemptEach() = runTest {
        var calls = 0
        val service = regions { if (++calls == 1) issue("kr1.kept") else throw IOException() }
        try {
            service.token()
            advance(hour)
            service.token()
            runCurrent()
            assertEquals(2, calls)
            service.onNetworkRecovered()
            runCurrent()
            assertEquals(3, calls)
            service.token()
            runCurrent()
            assertEquals(3, calls)
            service.clearTransientCooldowns()
            runCurrent()
            assertEquals(4, calls)
            service.setForeground(true)
            runCurrent()
            assertEquals(4, calls)
            service.measureAll()
            runCurrent()
            assertEquals(5, calls)
        } finally {
            service.close()
        }
    }

    @Test
    fun lateRetryAfterSurvivesMainRefusalAndBothKindsOfRetry() = runTest {
        lateRetryAfter(refuseNode = false)
    }

    @Test
    fun lateRetryAfterSurvivesNodeRefusalAndBothKindsOfRetry() = runTest {
        lateRetryAfter(refuseNode = true)
    }

    @Test
    fun lateRetryAfterBelongsOnlyToTheLoginThatRequestedIt() = runTest {
        for (node in listOf(false, true)) lateRetryAfter(refuseNode = node, switchLogin = true)
    }

    @Test
    fun aShortServerWaitDoesNotRemoveTheLocalMinuteAfterARefusal() = runTest {
        lateRetryAfter(refuseNode = false, shortWait = true)
    }

    private suspend fun TestScope.lateRetryAfter(
        refuseNode: Boolean,
        switchLogin: Boolean = false,
        shortWait: Boolean = false,
    ) {
        var login = 1L
        var calls = 0
        val respond = CompletableDeferred<Unit>()
        val service = regions(session = { login }) {
            when (++calls) {
                1 -> issue("kr1.first").copy(
                    nodeTokens = listOf("gz-1", "jp-1").associateWith {
                        RelayToken.NodeToken(nodeToken(it), wall + hour, validUntilMs = wall + 12 * hour)
                    },
                )
                2 -> {
                    respond.await()
                    val wait = if (shortWait) 5_000L else 900_000L
                    throw AccountServiceException("rate_limited", "slow down", 429, retryAfterMs = wait)
                }
                else -> issue("kr1.fresh.$calls").copy(expiresAtMs = wall + 90_000L)
            }
        }
        try {
            assertEquals("kr1.first", service.token())
            val generation = service.dialGeneration()
            advance(hour)
            assertEquals("kr1.first", service.token())
            runCurrent()
            assertEquals(2, calls, "Renewal must be waiting for the server")
            if (refuseNode) {
                service.refusedNodeToken("https://gz.example", nodeToken("gz-1"), generation)
            } else {
                service.refusedMainToken("kr1.first", generation)
            }
            if (switchLogin) {
                login++
                service.setActive(true)
                assertEquals("kr1.fresh.3", service.token())
            }
            respond.complete(Unit)
            runCurrent()
            if (switchLogin) {
                advance(60_000L)
                service.token()
                runCurrent()
                assertEquals(4, calls, "The next login only waits for its own one-minute cooldown")
                assertEquals("kr1.fresh.4", service.token())
                return
            }
            assertEquals(2, calls, "Rejecting one credential must not start another renewal")
            assertEquals(!refuseNode, service.hasIndependentNodeToken())
            assertEquals(if (refuseNode) "kr1.first" else null, service.mainTokenForSend("kr1.first"))
            if (shortWait) {
                advance(59_999L)
                service.hasIndependentNodeToken()
                runCurrent()
                assertEquals(2, calls)
                advance(1L)
                service.hasIndependentNodeToken()
                runCurrent()
                assertEquals(3, calls)
                return
            }
            service.onNetworkRecovered()
            runCurrent()
            assertEquals(2, calls, "Changing networks must respect Retry-After")
            advance(899_999L)
            service.clearTransientCooldowns()
            runCurrent()
            assertEquals(2, calls, "Manual retry must respect the last millisecond")
            advance(1L)
            service.clearTransientCooldowns()
            runCurrent()
            assertEquals(3, calls)
            assertEquals("kr1.fresh.3", service.token())
        } finally {
            respond.complete(Unit)
            service.close()
        }
    }

    @Test
    fun noUsableGrantSkipsBackoffAndJoinsOnlyTheExchangeInFlight() = runTest {
        var calls = 0
        val fresh = CompletableDeferred<RelayToken>()
        val service = regions {
            when (++calls) {
                1 -> issue("kr1.kept").copy(validUntilMs = wall + hour + 1L)
                2 -> throw AccountServiceException("rate_limited", "slow down", 429, retryAfterMs = 600_000L)
                else -> fresh.await()
            }
        }
        try {
            service.token()
            advance(hour)
            assertEquals("kr1.kept", service.token())
            runCurrent()
            advance(1L)
            val first = async { service.token() }
            val other = async { service.token() }
            runCurrent()
            assertEquals(3, calls)
            fresh.complete(issue("kr1.next"))
            assertEquals("kr1.next", first.await())
            assertEquals("kr1.next", other.await())
        } finally {
            service.close()
        }
    }

    @Test
    fun aFailedRenewalIsSilentUnlessTheLoginHasEnded() = runTest {
        val store = AccountStore(MemorySecretStore())
        val profile = SignedInAccount(AccountProfile("reader", "reader@example.com", "Test"), "active")
        store.write(AccountStore.Stored(refreshToken = "initial", account = profile))
        var calls = 0
        val api = AccountService(nowMs = { wall }, fetcher = AccountHttpFetcher { request ->
            if (request.url.endsWith("/api/oauth/token")) {
                AccountHttpResponse(200, """{"access_token":"access","refresh_token":"rotated","expires_in":86400}""".toByteArray())
            } else when (++calls) {
                1 -> AccountHttpResponse(200, """{"token":"kr1.kept","expiresAt":${wall + hour},"validUntil":${wall + 12 * hour}}""".toByteArray())
                2 -> AccountHttpResponse(503, """{"error":"server_error"}""".toByteArray())
                else -> AccountHttpResponse(403, """{"error":"account_disabled"}""".toByteArray())
            }
        })
        val owner = YuyuAccount(
            api, store, AccountClientInfo("Phone", "Android", "arm64", "1"),
            nowMs = { wall }, dispatcher = StandardTestDispatcher(testScheduler),
        )
        val service = regions(owner) { owner.relayToken() }
        try {
            assertEquals("kr1.kept", service.token())
            val before = owner.status.value
            advance(hour)
            assertEquals("kr1.kept", service.token())
            runCurrent()
            assertEquals(2, calls)
            assertEquals(before, owner.status.value)
            advance(60_000L)
            assertEquals("kr1.kept", service.token())
            runCurrent()
            assertEquals(SignedOutReason.DISABLED, (owner.status.value as AccountStatus.SignedOut).reason)
            assertNull(service.token())
        } finally {
            service.close()
        }
    }

    @Test
    fun aLateRefusalProtectsTheReplacementAndPreventsReissuingTheOldCredential() = runTest {
        var fresh = issue("kr1.first")
        val regions = regions { fresh }
        try {
            assertEquals("kr1.first", regions.token())
            val generation = regions.dialGeneration()
            advance(hour)
            fresh = issue("kr1.next")
            regions.token()
            runCurrent()
            regions.refusedMainToken("kr1.first", generation)
            assertEquals("kr1.next", regions.token())
            advance(hour)
            fresh = issue("kr1.first")
            regions.token()
            runCurrent()
            assertEquals("kr1.next", regions.token())
            regions.setActive(false)
            regions.setActive(true)
            assertEquals("kr1.first", regions.token())
            regions.refusedMainToken("kr1.first", generation)
            assertEquals("kr1.first", regions.token())
        } finally {
            regions.close()
        }
    }
}
