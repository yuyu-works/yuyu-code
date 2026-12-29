package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RelayRenewalTest {
    private val hour = 3_600_000L
    private var wall = 1_800_000_000_000L
    private var elapsed = 500_000L

    private fun issue(token: String) = RelayToken(token, wall + hour, validUntilMs = wall + 12 * hour)

    private suspend fun TestScope.regions(exchange: suspend () -> RelayToken) =
        RelayRegionService(
            accessToken = { null }, exchangeRelayToken = exchange,
            fetcher = AccountHttpFetcher { AccountHttpResponse(503, byteArrayOf()) },
            nowMs = { wall }, elapsedMs = { elapsed }, dispatcher = StandardTestDispatcher(testScheduler),
        ).also { it.setActive(true) }

    private fun advance(ms: Long) {
        elapsed += ms
        wall += ms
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
