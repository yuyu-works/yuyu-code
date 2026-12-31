package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.BalanceRequests
import com.anzhiyu.yuyucode.android.app.balanceRequestKey
import com.anzhiyu.yuyucode.android.app.retainingBalanceFailures
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.hosts.providerBalanceLabel
import com.anzhiyu.yuyucode.android.ui.hosts.hasBalanceError
import com.anzhiyu.yuyucode.kit.model.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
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
    private val requests = BalanceRequests(host)

    @Test
    fun cardRetryOutlivesTheListItemButNotTheUsagePage() = runTest {
        val pageJob = Job()
        val scope = CoroutineScope(coroutineContext + pageJob)
        host.value = host.value.copy(providers = listOf(first))
        val target = UsageProviders(listOf(host.value)).rows.values.single().target
        val reply = CompletableDeferred<HostProviderBalance>()
        var calls = 0
        val retry = balanceRetry(scope, read = { source ->
            requests.refresh(source.provider) { calls++; reply.await() }
        }) { error("Unexpected failure for $it") }
        val item = launch(start = CoroutineStart.UNDISPATCHED) {
            retry(target)
            awaitCancellation()
        }
        testScheduler.runCurrent()
        val syncing = CompletableDeferred<Unit>()
        val page = async {
            refreshUsageBalances(listOf(host.value), sync = { syncing.await() }) { state, provider ->
                requests.refresh(provider, state.onlineEpoch) { calls++; reply.await() }
            }
        }
        testScheduler.runCurrent()
        item.cancelAndJoin()
        assertEquals(1, calls)
        assertEquals(true, first.balanceRequestKey in requests.inFlight.value)
        reply.complete(HostProviderBalance(total = 7.0))
        testScheduler.runCurrent()
        assertEquals(7.0, host.value.providers.single().balance?.total)
        syncing.complete(Unit)
        assertEquals(emptyList<String>(), page.await())
        assertEquals(1, calls)
        assertEquals(7.0, host.value.providers.single().balance?.total)

        val hanging = balanceRetry(scope, read = { source ->
            requests.refresh(source.provider) { awaitCancellation() }
        }) { error("Cancellation must not report a failure") }
        hanging(target)
        testScheduler.runCurrent()
        assertEquals(true, first.balanceRequestKey in requests.inFlight.value)
        pageJob.cancelAndJoin()
        assertEquals(true, requests.inFlight.value.isEmpty())
        assertNull(host.value.providers.single().balance?.error)
    }

    @Test
    fun changedConfigurationStartsItsOwnReadAndKeepsItsBusyState() = runTest {
        val oldReply = CompletableDeferred<HostProviderBalance>()
        val old = async(start = CoroutineStart.UNDISPATCHED) {
            requests.refresh(first) { oldReply.await() }
        }
        val changed = first.copy(key = ProviderKeySummary(set = true, last4 = "5678"))
        host.value = host.value.copy(providers = listOf(changed))
        assertEquals(false, changed.balanceRequestKey in requests.inFlight.value)
        val newReply = CompletableDeferred<HostProviderBalance>()
        val fresh = async(start = CoroutineStart.UNDISPATCHED) {
            requests.refresh(changed) { newReply.await() }
        }
        assertEquals(2, requests.inFlight.value.size)
        oldReply.complete(HostProviderBalance(total = 99.0))
        assertNull(old.await())
        assertEquals(setOf(changed.balanceRequestKey), requests.inFlight.value.keys)
        newReply.complete(HostProviderBalance(total = 7.0))
        assertEquals(7.0, fresh.await()?.total)
        assertEquals(7.0, host.value.providers.single().balance?.total)
        assertEquals(true, requests.inFlight.value.isEmpty())
    }

    @Test
    fun detailCanReadBeforeTheHostListLoadsWithoutWritingTheList() = runTest {
        host.value = host.value.copy(providers = emptyList())
        val answer = HostProviderBalance(total = 7.0)
        val reply = CompletableDeferred<HostProviderBalance>()
        val detail = async(start = CoroutineStart.UNDISPATCHED) {
            requests.refresh(first) { reply.await() }
        }
        assertEquals(setOf(first.balanceRequestKey), requests.inFlight.value.keys)
        host.value = host.value.copy(providers = listOf(second))
        reply.complete(answer)
        assertEquals(answer, detail.await())
        assertEquals(listOf(second), host.value.providers)
    }

    @Test
    fun detailCanReadWithANewKeyWithoutChangingTheOldListEntry() = runTest {
        val listed = first.copy(key = ProviderKeySummary(set = true, last4 = "1234"))
        val detail = listed.copy(key = ProviderKeySummary(set = true, last4 = "5678"))
        val providers = listOf(listed, second)
        host.value = host.value.copy(providers = providers)
        var calls = 0
        val reading = requests.refresh(detail) {
            calls++
            HostProviderBalance(total = 7.0)
        }
        assertEquals(1, calls)
        assertEquals(7.0, reading?.total)
        assertSame(providers, host.value.providers)
        assertEquals(listOf(listed, second), host.value.providers)
    }

    @Test
    fun matchingListBroadcastBeforeReplyIsStillASuccess() = runTest {
        val answer = HostProviderBalance(total = 7.0, fetchedAt = 2400.0)
        val notification = CompletableDeferred<HostUiState>()
        val listed = launch(start = CoroutineStart.UNDISPATCHED) { host.value = notification.await() }
        val result = async(start = CoroutineStart.UNDISPATCHED) {
            requests.refresh(first) { listed.join(); answer }
        }
        val joined = async(start = CoroutineStart.UNDISPATCHED) {
            requests.refresh(first) { error("Already reading") }
        }
        val detected = first.copy(balanceSpec = ProviderBalanceSpec("new-api"), balance = answer)
        val published = host.value.copy(providers = listOf(detected, second))
        notification.complete(published)
        assertEquals(answer, result.await())
        assertEquals(answer, joined.await())
        assertSame(published, host.value)
    }

    @Test
    fun quotaHomeIgnoresOfflineHostsAndMoneyOnlyCardsButKeepsIncludedLimits() {
        val key = first.copy(balance = HostProviderBalance(total = 7.0, limit = 20.0, scope = "key"))
        val ready = host.value.copy(agentsEpoch = host.value.connectionEpoch, providers = listOf(key))
        val waiting = host.value.copy(id = "waiting", providers = emptyList())
        val offline = waiting.copy(linkVisual = HostLinkVisual.Offline)
        val money = PlanCardItem(
            cardKey = "cash", agentId = "demo", title = "Demo", subtitle = null, planTier = null,
            limits = emptyList(), balances = listOf(ProviderBalance("Cash", 12.0, "USD")), resets = null,
            readAt = 10.0, primaryHostId = ready.id, hosts = emptyList(), status = PlanStatus(), harness = "demo",
        )
        val providers = UsageProviders(listOf(ready, offline))
        assertEquals(QuotaHome.KEYS, providers.home(emptyList(), listOf(ready, offline)))
        assertEquals(QuotaHome.KEYS, providers.home(listOf(money), listOf(ready)))
        assertEquals(7.0, providers.keyTile?.left)
        assertEquals(65, providers.keyTile?.percent)
        assertEquals(QuotaHome.READING, providers.home(emptyList(), listOf(ready, waiting)))
        assertEquals(QuotaHome.UNREAD, providers.home(emptyList(), listOf(ready, waiting.copy(agentsReadFailed = true))))
        val included = money.copy(isProvider = true, limits = listOf(PlanLimit("week", "Week", 25.0)))
        assertEquals(QuotaHome.PLANS, providers.home(listOf(included), listOf(ready)))
        val wallet = ready.copy(providers = listOf(first))
        val wallets = UsageProviders(listOf(wallet, waiting))
        assertEquals(QuotaHome.BALANCE, wallets.home(listOf(money), listOf(wallet, waiting)))
        assertEquals(QuotaHome.PLANS, wallets.home(listOf(money.copy(status = PlanStatus(loginRequired = true))), listOf(wallet)))
    }

    @Test
    fun separateWalletsStillOfferRecentSpend() {
        val one = first.copy(key = ProviderKeySummary(set = true, last4 = "1111"))
        val two = one.copy(id = "b", key = ProviderKeySummary(set = true, last4 = "2222"))
        val data = UsageProviders(listOf(host.value.copy(providers = listOf(one, two))))
        assertEquals(true, data.hasSeparateBalances)
        assertEquals(true, data.showMeteredSpend)
        assertEquals(false, UsageProviders(listOf(host.value)).showMeteredSpend)
    }

    @Test
    fun providerListLabelsThePreviousAmountInItsOwnCurrency() {
        for ((reader, error) in listOf(
            "auto" to "timeout",
            "deepseek" to "Balance request failed (HTTP 401).",
            "auto" to "No supported balance endpoint was detected.",
        )) {
            val old = first.copy(balanceSpec = ProviderBalanceSpec(reader),
                balance = first.balance?.copy(error = error, currency = "CNY"))
            assertEquals(true, old.hasBalanceError)
            assertEquals("上次 ¥30.00", old.providerBalanceLabel(true))
            assertEquals("Last ¥30.00", old.providerBalanceLabel(false))
            assertNull(old.copy(balance = old.balance?.copy(total = null)).providerBalanceLabel(true))
            assertNull(old.copy(balance = old.balance?.copy(total = Double.NaN)).providerBalanceLabel(true))
        }
        val key = first.copy(balance = HostProviderBalance(total = 7.0, currency = "CNY", scope = "key"))
        assertEquals(false, key.hasBalanceError)
        assertEquals("密钥额度 ¥7.00", key.providerBalanceLabel(true))
        assertEquals("Unlimited", key.copy(balance = HostProviderBalance(unlimited = true)).providerBalanceLabel(false))
    }

    @Test
    fun cardAndPageShareOnePendingReadPerComputerAndProvider() = runTest {
        val unread = first.copy(balance = null)
        host.value = host.value.copy(providers = listOf(unread))
        val other = MutableStateFlow(host.value.copy(id = "other"))
        val otherRequests = BalanceRequests(other)
        val answer = CompletableDeferred<HostProviderBalance>()
        var calls = 0
        val card = async(start = CoroutineStart.UNDISPATCHED) {
            requests.refresh(unread) { calls++; answer.await() }
        }
        assertEquals(setOf(first.balanceRequestKey), requests.inFlight.value.keys)
        val page = async {
            refreshUsageBalances(listOf(host.value, other.value), sync = {}) { state, provider ->
                val reader = if (state.id == "other") otherRequests else requests
                reader.refresh(provider, state.onlineEpoch) { calls++; answer.await() }
            }
        }
        testScheduler.runCurrent()
        assertEquals(2, calls)
        answer.complete(HostProviderBalance(total = 7.0))
        assertEquals(7.0, card.await()?.total)
        assertEquals(emptyList<String>(), page.await())
        assertEquals(7.0, other.value.providers.single().balance?.total)
        assertEquals(true, requests.inFlight.value.isEmpty())
        requests.refresh(host.value.providers.single()) { calls++; null }
        assertEquals(3, calls)
        assertEquals(true, requests.inFlight.value.isEmpty())
    }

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
            BalanceRequests(target).refresh(provider) { if (provider == auto) auto.balance else null }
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
        for (providers in listOf(emptyList<HostModelProvider>(), listOf(first.copy(name = "Changed")))) {
            host.value = host.value.copy(providers = original)
            val result = requests.refresh(first) {
                host.update { it.copy(providers = providers) }
                HostProviderBalance(total = 99.0)
            }
            assertNull(result)
            assertEquals(providers, host.value.providers)
        }
        host.value = host.value.copy(providers = listOf(first))
        val reconnected = CompletableDeferred<Unit>()
        val failed = refreshUsageBalances(listOf(host.value), sync = {
            host.update { it.copy(connectionEpoch = it.connectionEpoch + 1) }
            reconnected.complete(Unit)
        }) { state, provider ->
            reconnected.await()
            requests.refresh(provider, state.onlineEpoch) { first.balance }
        }
        assertEquals(listOf("Alpha"), failed)
        assertNull(balanceRefreshFailure(emptyList(), true))
    }

    @Test
    fun cancellingThePageDoesNotRecordATimeout() = runTest {
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            requests.refresh(first) { awaitCancellation() }
        }
        job.cancelAndJoin()
        assertEquals(true, requests.inFlight.value.isEmpty())
        assertEquals(original, host.value.providers)
    }

    @Test
    fun listErrorsClearOnTheNextReadAndMissingBalancesStayUnread() = runTest {
        val fromHost = first.copy(balance = first.balance?.copy(error = "timeout"))
        assertEquals(original, original.retainingBalanceFailures(listOf(fromHost)))
        val unread = first.copy(balance = null)
        host.value = host.value.copy(providers = listOf(unread))
        requests.refresh(unread) { null }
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
            val starts = mutableListOf<Long>()
            val failed = refreshUsageBalances(listOf(host.value), sync = { awaitCancellation() }) { state, provider ->
                starts.add(testScheduler.currentTime)
                requests.refresh(provider, state.onlineEpoch) {
                    if (provider == first) awaitCancellation()
                    provider.balance
                }
            }
            assertEquals(listOf(0L, 30_000L), starts)
            assertEquals(120_000L, testScheduler.currentTime)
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
            requests.refresh(host.value.providers.first()) { first.balance }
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
        requests.refresh(first) { null }
        val newer = first.copy(balance = HostProviderBalance(total = 10.0, fetchedAt = 2400.0))
        assertEquals(newer, listOf(newer).retainingBalanceFailures(host.value.providers).single())
        val edited = first.copy(key = ProviderKeySummary(set = true, last4 = "4321"))
        assertEquals(edited, listOf(edited).retainingBalanceFailures(host.value.providers).single())
        val previous = host.value.providers.first()
        val late = requests.refresh(previous) {
            host.update { it.copy(providers = listOf(newer).retainingBalanceFailures(it.providers)) }
            HostProviderBalance(total = 99.0, fetchedAt = 1800.0)
        }
        assertNull(late)
        assertEquals(newer, host.value.providers.single())
    }
}
