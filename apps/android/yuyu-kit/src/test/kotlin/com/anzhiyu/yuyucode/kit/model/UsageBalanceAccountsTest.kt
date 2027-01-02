package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class UsageBalanceAccountsTest {
    private fun source(
        host: String, time: Double, amount: Double = 10.0, error: String? = null,
        online: Boolean = true, name: String = "Example", preset: String? = "example",
        url: String? = null, suffix: String? = "4321", currency: String = "USD",
    ) = BalanceSource(
        host, "Computer $host",
        HostModelProvider(
            id = "provider-$host", name = name, presetId = preset,
            endpoints = ProviderEndpoints(chat = url),
            key = ProviderKeySummary(set = true, last4 = suffix),
            balanceSpec = ProviderBalanceSpec(reader = "example"),
            balance = HostProviderBalance(total = amount, currency = currency, fetchedAt = time, error = error),
        ),
        listOf("common", host), online,
    )

    private fun copy(
        host: String, amount: Double?, scope: String?, at: Double = 1.0, reader: String = "new-api",
        suffix: String = "1234", limit: Double? = null, accountId: String? = null,
        unlimited: Boolean? = null, error: String? = null, preset: String? = "demo",
    ): BalanceSource {
        val base = source(host, at, preset = preset, suffix = suffix, name = "Demo")
        return base.copy(provider = base.provider.copy(
            balanceSpec = ProviderBalanceSpec(reader),
            balance = HostProviderBalance(
                total = amount, fetchedAt = at, scope = scope, limit = limit, accountId = accountId,
                unlimited = unlimited, error = error,
            ),
        ))
    }

    @Test
    fun hostScopeSurvivesDecodingAndRefreshFailure() {
        val decoded = kotlinx.serialization.json.Json.decodeFromString<HostProviderBalance>(
            """{"total":12,"currency":"CNY","fetchedAt":1200,"scope":"key","accountId":"wallet"}""",
        )
        assertEquals("key", decoded.scope)
        assertEquals("wallet", decoded.accountId)
        assertEquals("keyQuota", usageMoney(false, "auto", decoded).kind)
        val failed = refreshedBalance(HostProviderBalance(error = "timeout"), decoded)
        assertEquals(decoded.copy(error = "timeout"), failed)
        assertEquals(decoded.copy(error = "unavailable"), refreshedBalance(null, decoded))
        assertEquals(decoded, refreshedBalance(decoded, failed))
    }

    @Test
    fun balanceCardsTotalsAndHomeTile() {
        val wallet = copy("wallet", 30.0, null, reader = "auto", preset = "other")
        val account = copy("account", 30.0, "account", limit = 50.0)
        val key = copy("new", 7.0, "key")
        val legacy = copy("old", 8.0, null, at = 2.0)
        val capped = copy("cap", 7.0, "key", limit = 20.0)
        val auto = copy("auto", 128.5, null, reader = "auto", limit = 150.0)
        val current = copy("current", 30.0, null, reader = "auto")
        val stale = copy("stale", 9.0, null, reader = "auto", suffix = "5678", error = "timeout")
        val failed = copy("timeout", null, null, reader = "auto", suffix = "5678", error = "timeout")
        val free = copy("free", null, null, at = 2.0, reader = "auto", unlimited = true)
        val custom = copy("custom", 4.0, null, reader = "auto", preset = null)
        val other = copy("second", 5.0, null, reader = "auto", preset = null)
        data class Case(
            val name: String, val sources: List<BalanceSource>, val cards: Int, val sum: Double?,
            val title: String, val tile: String?, val shown: Double?, val ring: Int? = null,
        )
        val cases = listOf(
            Case("a new first", listOf(key, legacy, wallet), 2, 30.0, "sum", "balance", 30.0),
            Case("a old first", listOf(legacy, copy("new", 7.0, "key", at = 3.0), wallet), 2, 30.0, "sum", "balance", 30.0),
            Case("a legacy cap", listOf(auto, wallet), 2, 30.0, "sum", "balance", 30.0),
            Case("b same suffix", listOf(account, capped), 2, 30.0, "sum", "balance", 30.0),
            Case("b legacy cap", listOf(account, auto), 2, 30.0, "sum", "balance", 30.0),
            Case("b legacy unlimited", listOf(account, free), 2, 30.0, "sum", "balance", 30.0),
            Case("c timeout", listOf(current, failed), 2, 30.0, "sum", "balance", 30.0),
            Case("c stale", listOf(current, stale), 2, 30.0, "sum", "balance", 30.0),
            Case("c another service", listOf(current, stale, other), 3, 35.0, "sum", "balance", 35.0),
            Case("d capped", listOf(capped), 1, 7.0, "keys", "quota", 7.0, 65),
            Case("d legacy cap", listOf(auto), 1, 128.5, "keys", "quota", 128.5, 14),
            Case("d remaining only", listOf(key), 1, 7.0, "keys", "keyQuota", 7.0),
            Case("d mixed keys", listOf(
                copy("cap", 37.66, "key", limit = 50.0), copy("new", 18.50, "key", suffix = "5678"),
            ), 2, 56.16, "keys", null, null),
            Case("e unlimited", listOf(free), 1, null, "unlimited", "unlimited", null),
            Case("f one custom", listOf(custom), 1, 4.0, "sum", "balance", 4.0),
            Case("f two custom", listOf(custom, other), 2, 9.0, "sum", "balance", 9.0),
            Case("g reversed", listOf(legacy, key, wallet), 2, 30.0, "sum", "balance", 30.0),
        )
        for (row in cases) {
            val result = usageBalances(row.sources)
            val title = result.page.title
            val sum = title.sums.singleOrNull()?.amount
            val tab = secondUsageTab(0, result.walletCount)
            assertEquals(row.cards, result.rows.size, row.name)
            assertEquals(row.sum, sum, row.name)
            assertEquals(row.title, title.kind, row.name)
            assertEquals(if (row.tile == "balance") "balance" else "quota", tab, row.name)
            assertEquals(row.tile, if (tab == "balance") "balance" else result.keyTile?.kind, row.name)
            assertEquals(row.shown, if (tab == "balance") sum else result.keyTile?.left, row.name)
            assertEquals(row.ring, result.keyTile?.percent, row.name)
            if (row.name.startsWith("c ")) {
                assertEquals(row.cards, result.walletCount, row.name)
                assertEquals(1, title.failed, row.name)
                assertEquals(false, result.hasSeparateBalances, row.name)
            }
            if (row.name in listOf("a new first", "a old first", "g reversed")) {
                val replies = mutableMapOf<String, BalanceSource>()
                for (reply in row.sources.take(2)) {
                    replies[reply.hostId] = reply
                    val snapshot = usageBalances(listOfNotNull(replies["new"], replies["old"], wallet))
                    val expected = if (replies.size == 1) reply.provider.balance?.total
                        else if (row.name == "a old first") 7.0 else 8.0
                    assertEquals(expected, snapshot.rows.values.first().reading.left, row.name)
                    assertEquals(30.0, snapshot.page.title.sums.single().amount, row.name)
                }
            }
        }
    }

    @Test
    fun walletIdsJoinDifferentKeysAndUnidentifiedWalletsStaySeparate() {
        val first = copy("a", 20.0, "account", accountId = " abc ")
        val other = copy("b", 30.0, "account", suffix = "5678", accountId = "abc", at = 2.0)
        val legacy = copy("c", 35.0, null, at = 3.0)
        val joined = usageBalances(listOf(first, other, legacy))
        assertEquals(1, joined.rows.size)
        assertEquals(35.0, joined.page.title.sums.single().amount)
        val second = copy("d", 20.0, "account", suffix = "9999", accountId = "def")
        assertEquals(40.0, usageBalances(listOf(first, second)).page.title.sums.single().amount)
        val unknown = copy("e", 20.0, "account", suffix = "7777")
        val separate = usageBalances(listOf(first, second, unknown))
        assertEquals(true, separate.hasSeparateBalances)
        assertEquals(3, separate.rows.size)
        assertEquals(emptyList<CurrencySum>(), separate.page.title.sums)
    }

    @Test
    fun zeroAndFailedWalletsStillOwnTheTabAndMultipleKeysHaveNoRing() {
        val key = copy("key", 7.0, null, reader = "sub2api")
        val capped = copy("cap", 10.0, "key", suffix = "7654", limit = 20.0)
        val keys = usageBalances(listOf(key, capped))
        assertNull(keys.keyTile)
        assertEquals(17.0, keys.page.title.sums.single().amount)
        val wallet = copy("wallet", 0.0, "account")
        val zero = usageBalances(listOf(wallet, capped))
        assertEquals("balance", secondUsageTab(0, zero.walletCount))
        assertEquals(0.0, zero.page.title.sums.single().amount)
        val failed = usageBalances(listOf(copy("old", 10.0, "account", error = "timeout"), capped))
        assertEquals("balance", secondUsageTab(0, failed.walletCount))
        assertEquals("failed", failed.page.title.kind)
        assertNull(failed.keyTile)
    }

    @Test
    fun newestSuccessSuppliesTheCardAndOnlineCopyHandlesActions() {
        val old = source("a", 1.0)
        val latest = source("b", 2.0, amount = 24.0, online = false)
        val failed = source("c", 2.0, error = "offline", online = false)
        val result = usageBalances(listOf(old, latest, failed))
        val row = result.rows.values.single()
        assertEquals(latest, row.source)
        assertEquals(old, row.target)
        assertNull(row.computer)
        assertEquals(listOf("common", "a", "b", "c"), row.users)
        assertEquals(listOf(CurrencySum("USD", 24.0)), result.page.title.sums)
        assertEquals(1, result.contributingAccounts)
        val online = latest.copy(online = true)
        assertEquals(online, usageBalances(listOf(online, old)).rows.values.single().target)
    }

    @Test
    fun failedCopiesCompareByTheirLastSuccess() {
        val ready = source("a", 2.0, amount = 10.0, online = false)
        val stale = source("b", 3.0, amount = 30.0, error = "timeout")
        val unread = ready.copy(provider = ready.provider.copy(balance = null, currency = "USD"))
        val timeout = source("c", 9.0, error = "timeout").provider
        val never = ready.copy(hostId = "c", provider = timeout.copy(balance = timeout.balance?.copy(total = null)))
        for (copies in listOf(listOf(ready, stale), listOf(stale, ready))) {
            val result = usageBalances(copies)
            val reading = result.rows.values.single().reading
            assertEquals("failed", reading.kind)
            assertEquals(30.0, reading.old)
            assertEquals(3.0, reading.at)
            assertEquals("failed", result.page.title.kind)
            assertEquals(emptyList<CurrencySum>(), result.page.title.sums)
        }
        for (copies in listOf(listOf(ready, never), listOf(never, ready))) {
            assertEquals(ready, usageBalances(copies).rows.values.single().source)
        }
        for (copies in listOf(listOf(unread, never), listOf(never, unread))) {
            assertEquals("failed", usageBalances(copies).rows.values.single().reading.kind)
        }
    }

    @Test
    fun matchingNamesShowTheOnlineTargetOfTheSharedKey() {
        val latest = copy("a", 20.0, "key", at = 2.0).copy(online = false)
        val online = copy("b", 10.0, "key")
        val other = copy("c", 5.0, "key", suffix = "5678")
        val row = usageBalances(listOf(latest, online, other)).rows.getValue(latest.key)
        assertEquals(latest, row.source)
        assertEquals(online, row.target)
        assertEquals(online.hostName, row.computer)
    }

    @Test
    fun latestErrorWinsWhenAllFailed() {
        val latest = source("a", 3.0, error = "(HTTP 401)", online = false)
        val older = source("b", 2.0, error = "timeout")
        val result = usageBalances(listOf(latest, older))
        val row = result.rows.values.single()
        assertEquals(latest, row.source)
        assertEquals(older, row.target)
        assertEquals("key", row.reading.kind)
        assertEquals(1, result.page.needs)
    }

    @Test
    fun aliasesKeepSeparateCardsButOnlyOneAmount() {
        val result = usageBalances(listOf(source("a", 1.0), source("b", 2.0, amount = 15.0, name = "Other")))
        assertEquals(2, result.page.order.cards.size)
        assertEquals(listOf(CurrencySum("USD", 15.0)), result.page.title.sums)
        assertEquals(1, result.contributingAccounts)
    }

    @Test
    fun distinctAccountsWithMatchingNamesShowTheirComputers() {
        val sources = listOf(
            source("a", 1.0), source("b", 1.0, suffix = "4322"), source("c", 1.0, preset = "other"),
            source("d", 1.0, currency = "CNY"), source("e", 1.0, suffix = null),
            source("f", 1.0, suffix = ""), source("g", 1.0, suffix = ""),
        )
        val result = usageBalances(sources)
        assertEquals(sources.map { it.hostName }, result.rows.values.map { it.computer })
        assertEquals(listOf(CurrencySum("CNY", 10.0), CurrencySum("USD", 10.0)), result.page.title.sums)
    }

    @Test
    fun customAddressesCompareHostOnlyAndUnknownHostsStaySeparate() {
        val result = usageBalances(listOf(
            source("a", 1.0, preset = null, url = "https://API.example.org/v1"),
            source("b", 2.0, preset = null, url = "https://api.example.org:8443/v2"),
            source("c", 1.0, preset = null, url = "https://other.example.org/v1"),
            source("d", 1.0, preset = null), source("e", 1.0, preset = null),
        ))
        assertEquals(4, result.rows.size)
        assertEquals(4, result.contributingAccounts)
        assertEquals("b", result.rows.values.first().source.hostId)
    }
}
