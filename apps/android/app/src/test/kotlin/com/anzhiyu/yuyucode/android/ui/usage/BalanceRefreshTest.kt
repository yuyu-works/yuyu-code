package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.refreshUsageBalance
import com.anzhiyu.yuyucode.android.app.retainingBalanceFailures
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.model.*
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class BalanceRefreshTest {
    private val first = HostModelProvider(
        id = "a", name = "Alpha", presetId = "alpha", balanceSpec = ProviderBalanceSpec("auto"),
        balance = HostProviderBalance(total = 30.0, fetchedAt = 1200.0),
    )
    private val second = first.copy(id = "b", name = "Beta", presetId = "beta", balance = HostProviderBalance(total = 5.0))
    private val original = listOf(first, second)
    private val host = MutableStateFlow(HostUiState("host", "Mac", linkVisual = HostLinkVisual.Online, providers = original))

    @Test
    fun subscribedPageKeepsTimeoutAfterUnchangedListAndClearsItOnSuccess() = runTest {
        val pages = mutableListOf<UsageProviders>()
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            host.usageUpdates().collect { pages.add(UsageProviders(listOf(it))) }
        }
        try {
            assertEquals(35.0, pages.single().page.title.sums.single().amount)
            val failed = pages.single().refreshBalances { target ->
                val reading = host.refreshUsageBalance(target.provider) {
                    if (target.provider == first) withTimeout(1) { delay(10) }
                    target.provider.balance
                }
                reading != null && reading.error.isNullOrEmpty()
            }
            host.update { it.copy(providers = original.retainingBalanceFailures(it.providers)) }
            yield()
            assertEquals(listOf("Alpha"), failed)
            assertEquals("Alpha 的余额没刷到", balanceRefreshFailure(failed, true))
            assertEquals("Couldn’t refresh balances for Alpha", balanceRefreshFailure(failed, false))
            val page = pages.last()
            val card = page.rows.getValue("host/a").reading
            assertEquals("failed", card.kind)
            assertEquals(30.0, card.old)
            assertEquals(1200.0, card.at)
            assertEquals(1, page.page.title.failed)
            assertEquals(5.0, page.page.title.sums.single().amount)
            host.refreshUsageBalance(host.value.providers.first()) { first.balance }
            yield()
            assertEquals(0, pages.last().page.title.failed)
            assertEquals(35.0, pages.last().page.title.sums.single().amount)
        } finally {
            job.cancel()
        }
    }

    @Test
    fun editedProviderAndNewerListDoNotInheritFailures() = runTest {
        host.refreshUsageBalance(first) { null }
        val newer = first.copy(balance = HostProviderBalance(total = 10.0, fetchedAt = 2400.0))
        assertEquals(newer, listOf(newer).retainingBalanceFailures(host.value.providers).single())
        val edited = first.copy(key = ProviderKeySummary(set = true, last4 = "4321"))
        assertEquals(edited, listOf(edited).retainingBalanceFailures(host.value.providers).single())
        val previous = host.value.providers.first()
        host.refreshUsageBalance(previous) {
            host.update { it.copy(providers = listOf(newer).retainingBalanceFailures(it.providers)) }
            null
        }
        assertNull(host.value.providers.single().balance?.error)
    }
}
