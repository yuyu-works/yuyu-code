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
        assertEquals(listOf(CurrencySum("CNY", 10.0), CurrencySum("USD", 60.0)), result.page.title.sums)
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
