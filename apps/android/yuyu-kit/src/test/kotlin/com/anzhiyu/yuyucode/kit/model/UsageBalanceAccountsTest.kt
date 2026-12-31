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

    @Test
    fun keyTotalsStayLabelledWhenAnotherKeyNeedsAttention() {
        val remaining = source("a", 1.0)
        val empty = source("b", 2.0, amount = 0.0, suffix = "8765")
        val result = usageBalances(listOf(remaining, empty).map {
            it.copy(provider = it.provider.copy(balance = it.provider.balance?.copy(scope = "key")))
        })
        assertEquals("need", result.page.title.kind)
        assertEquals(true, result.page.keyTotals)
        assertEquals(1, result.contributingAccounts)
        assertEquals(listOf(CurrencySum("USD", 10.0)), result.page.totals)
    }

    @Test
    fun failedBalanceRetainsItsDateWithoutContributingToTotals() {
        val result = usageBalances(listOf(source("a", 123.0, 19.0, error = "timeout")))
        assertEquals(19.0, result.rows.values.single().reading.old)
        assertEquals(123.0, result.rows.values.single().reading.at)
        assertEquals("failed", result.page.title.kind)
        assertEquals(emptyList<CurrencySum>(), result.page.totals)
        assertEquals(0, result.contributingAccounts)
        val partial = usageBalances(listOf(source("a", 123.0, 19.0, error = "timeout"),
            source("b", 124.0, 10.0, preset = "other")))
        assertEquals(1, partial.page.title.failed)
        assertEquals(listOf(CurrencySum("USD", 10.0)), partial.page.totals)
    }

    @Test
    fun uncappedKeyIsNotWalletCash() {
        val balance = ModelJson.decodeFromString(HostProviderBalance.serializer(),
            """{"scope":"key","total":8,"currency":"USD","fetchedAt":2}""")
        val key = source("b", 2.0, suffix = "8765").let { it.copy(provider = it.provider.copy(balance = balance)) }
        assertEquals("quota", key.reading.kind)
        assertNull(key.reading.percent)
        assertEquals(8.0, key.reading.left)
        val wallet = source("a", 1.0, 30.0)
        assertEquals(listOf(CurrencySum("USD", 30.0)), usageBalances(listOf(wallet, key)).page.totals)
        assertEquals("keys", usageBalances(listOf(key)).page.title.kind)
        val copy = source("c", 3.0, 7.0, suffix = "8765")
        val synced = usageBalances(listOf(key, copy))
        assertEquals(7.0, synced.rows.values.single().reading.left)
        val explicitWallet = copy.copy(provider = copy.provider.copy(balance = balance.copy(scope = "account", total = 31.0)))
        assertEquals(2, usageBalances(listOf(key, explicitWallet)).rows.size)
        assertEquals(listOf(CurrencySum("USD", 31.0)), usageBalances(listOf(key, explicitWallet)).page.totals)
        assertEquals(emptyList<CurrencySum>(), usageBalances(listOf(wallet, key, source("d", 1.0, suffix = "abcd"))).page.totals)
    }

    @Test
    fun differentKeysMayShareAWalletRegardlessOfAmount() {
        val a = source("a", 1.0, 30.0)
        for (amount in listOf(30.0, 23.0)) {
            val b = source("b", 2.0, amount, suffix = "8765")
            val result = usageBalances(listOf(a, b))
            assertEquals(2, result.rows.size)
            assertEquals(emptyList<CurrencySum>(), result.page.totals)
            assertEquals(0, result.contributingAccounts)
            assertEquals(listOf(CurrencySum("USD", 10.0)),
                usageBalances(listOf(a, b, source("c", 1.0, preset = "other"))).page.totals)
        }
    }

    @Test
    fun presetAndCustomKeysCanShareAnEndpointOnAnOlderCopy() {
        val old = source("a", 1.0, 30.0, url = "https://one.example/v1").let {
            it.copy(provider = it.provider.copy(endpoints = it.provider.endpoints.copy(responses = "https://API.example.org/")))
        }
        val latest = source("b", 2.0, 31.0, url = "https://one.example/v1")
        val custom = source("c", 2.0, 32.0, preset = null, suffix = "9876", url = "https://api.example.org/v1")
        val result = usageBalances(listOf(old, latest, custom))
        assertEquals(2, result.rows.size)
        assertEquals(emptyList<CurrencySum>(), result.page.totals)
        assertEquals(true, result.hasSeparateBalances)
    }

    @Test
    fun knownWalletsUseTheAccountIdAcrossKeys() {
        fun wallet(host: String, id: String, amount: Int) = source(host, 1.0, suffix = host).let {
            val balance = ModelJson.decodeFromString(HostProviderBalance.serializer(),
                """{"accountId":"$id","total":$amount,"fetchedAt":$amount}""")
            it.copy(provider = it.provider.copy(balance = balance))
        }
        val result = usageBalances(listOf(wallet("a", "same", 30), wallet("b", "same", 31), wallet("c", "other", 7)))
        assertEquals(2, result.rows.size)
        assertEquals(listOf(CurrencySum("USD", 38.0)), result.page.totals)
    }

    @Test
    fun newestSuccessSuppliesTheCardAndOnlineCopyHandlesActions() {
        val old = source("a", 1.0)
        val latest = source("b", 2.0, amount = 24.0, online = false)
        val failed = source("c", 3.0, error = "offline", online = false)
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
