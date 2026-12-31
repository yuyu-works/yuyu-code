package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.refreshUsageBalance
import com.anzhiyu.yuyucode.android.app.retainingBalanceFailures
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.model.*
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class BalanceRefreshTest {
    private val first = HostModelProvider(
        id = "a", name = "Alpha", presetId = "alpha", balanceSpec = ProviderBalanceSpec("auto"),
        balance = HostProviderBalance(total = 30.0, fetchedAt = 1200.0),
    )
    private val second = first.copy(id = "b", name = "Beta", presetId = "beta", balance = HostProviderBalance(total = 5.0))
    private val original = listOf(first, second)
    private val host = MutableStateFlow(HostUiState("host", "Mac", linkVisual = HostLinkVisual.Online, providers = original))

    @Test
    fun wholePageReadsBothCopiesAndRetriesAutoDetection() = runTest {
        val wallet = first.copy(key = ProviderKeySummary(set = true, last4 = "1234"))
        val other = wallet.copy(balance = HostProviderBalance(total = 20.0, fetchedAt = 1100.0))
        val auto = second.copy(balance = HostProviderBalance(error = "No supported balance endpoint was detected."))
        val local = first.copy(id = "local", isLocal = true)
        val none = first.copy(id = "none", balanceSpec = null)
        val a = MutableStateFlow(host.value.copy(providers = listOf(wallet, auto, local, none)))
        val b = MutableStateFlow(host.value.copy(id = "other", providers = listOf(other)))
        val offline = host.value.copy(id = "offline", linkVisual = HostLinkVisual.Offline)
        val calls = mutableListOf<String>()
        val failed = refreshUsageBalances(listOf(a.value, b.value, offline), sync = {}) { state, provider ->
            calls.add(state.id + "/" + provider.id)
            val target = if (state.id == a.value.id) a else b
            target.refreshUsageBalance(provider) { if (provider == auto) auto.balance else null }
        }
        assertEquals(listOf("host/a", "host/b", "other/a"), calls.sorted())
        assertEquals(listOf("Alpha", "Beta"), failed)
        val page = UsageProviders(listOf(a.value, b.value))
        assertEquals(1, page.page.title.failed)
        assertEquals(30.0, page.rows.getValue("host/a").reading.old)
        assertEquals(0, page.page.title.sums.size)
    }

    @Test
    fun removedReplacedOrDisconnectedProvidersCannotReportSuccess() = runTest {
        for (providers in listOf(emptyList(), listOf(first.copy(name = "Changed")))) {
            host.value = host.value.copy(providers = original)
            val result = host.refreshUsageBalance(first) {
                host.update { it.copy(providers = providers) }
                HostProviderBalance(total = 99.0)
            }
            assertNull(result)
            assertEquals(providers, host.value.providers)
        }
        host.value = host.value.copy(providers = listOf(first))
        val failed = refreshUsageBalances(listOf(host.value), sync = {
            host.update { it.copy(connectionEpoch = it.connectionEpoch + 1) }
        }) { state, provider ->
            host.refreshUsageBalance(provider, state.onlineEpoch) { first.balance }
        }
        assertEquals(listOf("Alpha"), failed)
        assertNull(balanceRefreshFailure(emptyList(), true))
    }

    @Test
    fun cancellingThePageDoesNotRecordATimeout() = runTest {
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            host.refreshUsageBalance(first) { awaitCancellation() }
        }
        job.cancelAndJoin()
        assertEquals(original, host.value.providers)
    }

    @Test
    fun listErrorsClearOnTheNextReadAndMissingBalancesStayUnread() = runTest {
        val fromHost = first.copy(balance = first.balance?.copy(error = "timeout"))
        assertEquals(original, original.retainingBalanceFailures(listOf(fromHost)))
        val unread = first.copy(balance = null)
        host.value = host.value.copy(providers = listOf(unread))
        host.refreshUsageBalance(unread) { null }
        assertEquals(listOf(unread), listOf(unread).retainingBalanceFailures(host.value.providers))
        assertEquals(emptyList<HostModelProvider>(), emptyList<HostModelProvider>().retainingBalanceFailures(host.value.providers))
    }

    @Test
    fun subscribedPageKeepsTimeoutAfterUnchangedListAndClearsItOnSuccess() = runTest {
        val pages = mutableListOf<UsageProviders>()
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            host.usageUpdates().collect { pages.add(UsageProviders(listOf(it))) }
        }
        try {
            assertEquals(35.0, pages.single().page.title.sums.single().amount)
            val failed = refreshUsageBalances(listOf(host.value), sync = { awaitCancellation() }) { state, provider ->
                host.refreshUsageBalance(provider, state.onlineEpoch) {
                    if (provider == first) awaitCancellation()
                    provider.balance
                }
            }
            assertEquals(60_000L, testScheduler.currentTime)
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
            assertEquals(first, host.value.providers.first())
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
