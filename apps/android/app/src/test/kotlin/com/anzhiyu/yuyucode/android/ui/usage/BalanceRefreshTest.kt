package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.refreshUsageBalance
import com.anzhiyu.yuyucode.android.app.mergingBalances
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

    @Test
    fun newerPhoneTimeWinsOnlyWhenBalanceContentMatches() {
        val phone = HostProviderBalance(total = 30.0, fetchedAt = 300.0)
        val listed = phone.copy(fetchedAt = 100.0)
        val changed = listed.copy(total = 7.0)
        val failed = listed.copy(error = "timeout")
        fun merge(next: HostProviderBalance, old: HostProviderBalance = phone) =
            listOf(first.copy(balance = next)).mergingBalances(listOf(first.copy(balance = old))).single().balance
        assertEquals(phone, merge(listed))
        assertEquals(changed, merge(changed))
        assertEquals(failed, merge(failed))
        assertEquals(changed, merge(changed, phone.copy(error = "timeout", phoneRefreshFailed = true)))
    }

    @Test
    fun retrySpinnerBelongsToThePageAndSurvivesRowRemoval() = runTest {
        val job = Job()
        val busy = mutableSetOf<String>()
        val target = UsageProviders(listOf(host.value)).rows.getValue("host/a").target
        val retry = balanceRetry(CoroutineScope(coroutineContext + job), busy, read = {
            host.refreshUsageBalance(it.provider) { awaitCancellation() }
        }) { error("Cancelled retry reported failure") }
        val row = launch(start = CoroutineStart.UNDISPATCHED) { retry(target); awaitCancellation() }
        testScheduler.runCurrent()
        row.cancelAndJoin()
        assertEquals(setOf("host/a"), busy)
        job.cancelAndJoin()
        assertEquals(true, busy.isEmpty())
        assertEquals(original, host.value.providers)
    }

    @Test
    fun lateListCannotRollBackTheSharedWalletOrCarryItAcrossAKeyChange() = runTest {
        val wallet = first.copy(key = ProviderKeySummary(set = true, last4 = "1234"), balanceSpec = ProviderBalanceSpec("fixed"))
        host.value = host.value.copy(providers = listOf(wallet))
        val other = host.value.copy(id = "other", linkVisual = HostLinkVisual.Offline,
            providers = listOf(wallet.copy(balance = HostProviderBalance(total = 20.0, fetchedAt = 2000.0))))
        fun total() = UsageProviders(listOf(host.value, other)).page.title.sums.single().amount
        val listed = CompletableDeferred<Unit>()
        val written = CompletableDeferred<Unit>()
        assertEquals(20.0, total())
        refreshUsageBalances(listOf(host.value, other), sync = {
            val old = host.value.providers
            listed.complete(Unit)
            written.await()
            assertEquals(30.0, total())
            host.update { it.copy(providers = old.mergingBalances(it.providers)) }
        }) { state, provider ->
            listed.await()
            host.refreshUsageBalance(provider, state.onlineEpoch) {
                HostProviderBalance(total = 30.0, fetchedAt = 3000.0)
            }.also { written.complete(Unit) }
        }
        assertEquals(30.0, total())
        val changed = wallet.copy(key = ProviderKeySummary(set = true, last4 = "5678"),
            balance = HostProviderBalance(total = 8.0, fetchedAt = 1000.0))
        assertEquals(changed, listOf(changed).mergingBalances(host.value.providers).single())
    }

    @Test
    fun cancellingOnePageDoesNotCancelAnotherPagesRead() = runTest {
        val closed = launch(start = CoroutineStart.UNDISPATCHED) {
            host.refreshUsageBalance(first) { awaitCancellation() }
        }
        val reply = CompletableDeferred<HostProviderBalance>()
        val open = async(start = CoroutineStart.UNDISPATCHED) {
            host.refreshUsageBalance(first) { reply.await() }
        }
        closed.cancelAndJoin()
        assertEquals(original, host.value.providers)
        reply.complete(HostProviderBalance(total = 7.0))
        assertEquals(7.0, open.await()?.total)
        assertEquals(7.0, host.value.providers.first().balance?.total)
    }

    @Test
    fun queuedTimeoutDoesNotMarkASuccessfulCardRetryAsStale() = runTest {
        val unread = second.copy(balance = null)
        host.value = host.value.copy(providers = listOf(first, unread))
        val target = UsageProviders(listOf(host.value)).rows.getValue("host/b").target
        val waiting = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val page = async {
            refreshUsageBalances(listOf(host.value), sync = {}) { state, provider ->
                host.refreshUsageBalance(provider, state.onlineEpoch) {
                    if (provider == unread) awaitCancellation()
                    waiting.complete(Unit)
                    release.await()
                    first.balance
                }
            }
        }
        waiting.await()
        val answer = HostProviderBalance(total = 7.0, fetchedAt = 3000.0)
        val retry = balanceRetry(this, mutableSetOf(), read = { source ->
            host.refreshUsageBalance(source.provider) { answer }
        }) { error("Unexpected failure for $it") }
        retry(target)
        testScheduler.runCurrent()
        assertEquals(answer, host.value.providers.last().balance)
        release.complete(Unit)
        assertEquals(listOf("Beta"), page.await())
        assertEquals(answer, host.value.providers.last().balance)
        assertEquals(37.0, UsageProviders(listOf(host.value)).page.title.sums.single().amount)
    }

    @Test
    fun detailUsesItsReplyWithoutOverwritingMissingOrDifferentProviders() = runTest {
        val detail = first.copy(key = ProviderKeySummary(set = true, last4 = "5678"))
        for (list in listOf(emptyList<HostModelProvider>(), original)) {
            host.value = host.value.copy(providers = list)
            val result = host.refreshUsageBalance(detail) { HostProviderBalance(total = 7.0) }
            assertEquals(7.0, result?.total)
            assertEquals(list, host.value.providers)
        }
    }

    @Test
    fun matchingListBroadcastBeforeReplyIsStillASuccess() = runTest {
        val answer = HostProviderBalance(total = 7.0, fetchedAt = 2400.0)
        val notification = CompletableDeferred<HostUiState>()
        val listed = launch(start = CoroutineStart.UNDISPATCHED) { host.value = notification.await() }
        val result = async(start = CoroutineStart.UNDISPATCHED) {
            host.refreshUsageBalance(first) { listed.join(); answer }
        }
        val detected = first.copy(balanceSpec = ProviderBalanceSpec("new-api"), balance = answer)
        val published = host.value.copy(providers = listOf(detected, second))
        notification.complete(published)
        assertEquals(answer, result.await())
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
    fun changedNameOrBudgetPreservesTheEditAndReturnsTheReply() = runTest {
        val answer = HostProviderBalance(total = 99.0)
        for (edited in listOf(first.copy(name = "Changed"), first.copy(budget = ProviderBudget(50.0, "USD")))) {
            host.value = host.value.copy(providers = original)
            val result = host.refreshUsageBalance(first) {
                host.update { it.copy(providers = listOf(edited)) }
                answer
            }
            assertEquals(answer, result)
            assertEquals(edited, host.value.providers.single())
        }
    }

    @Test
    fun aNewConnectionRejectsTheOldReplyAndSkipsQueuedReads() = runTest {
        val epoch = host.value.onlineEpoch
        val result = host.refreshUsageBalance(first, epoch) {
            host.update { it.copy(connectionEpoch = it.connectionEpoch + 1) }
            first.balance
        }
        assertNull(result)
        assertNull(host.refreshUsageBalance(first, epoch) { first.balance })
        assertEquals(original, host.value.providers)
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
        assertEquals(original, original.mergingBalances(listOf(fromHost)))
        val unread = first.copy(balance = null)
        host.value = host.value.copy(providers = listOf(unread))
        host.refreshUsageBalance(unread) { null }
        assertEquals(listOf(unread), listOf(unread).mergingBalances(host.value.providers))
        assertEquals(emptyList<HostModelProvider>(), emptyList<HostModelProvider>().mergingBalances(host.value.providers))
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
                host.refreshUsageBalance(provider, state.onlineEpoch) {
                    if (provider == first) awaitCancellation()
                    provider.balance
                }
            }
            assertEquals(listOf(0L, 30_000L), starts)
            assertEquals(120_000L, testScheduler.currentTime)
            host.update { it.copy(providers = original.mergingBalances(it.providers)) }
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
        assertEquals(newer, listOf(newer).mergingBalances(host.value.providers).single())
        val edited = first.copy(key = ProviderKeySummary(set = true, last4 = "4321"))
        assertEquals(edited, listOf(edited).mergingBalances(host.value.providers).single())
        val previous = host.value.providers.first()
        val late = host.refreshUsageBalance(previous) {
            host.update { it.copy(providers = listOf(newer).mergingBalances(it.providers)) }
            HostProviderBalance(total = 99.0, fetchedAt = 1800.0)
        }
        assertEquals(99.0, late?.total)
        assertEquals(newer, host.value.providers.single())
    }
}
