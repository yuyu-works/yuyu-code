package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.kit.model.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class BalanceRefreshTest {
    @Test
    fun timeoutDoesNotReplaceTheLatestReadingWithAnOlderOfflineCopy() {
        val provider = HostModelProvider("p", "Provider", presetId = "example",
            key = ProviderKeySummary(set = true, last4 = "4444"), balanceSpec = ProviderBalanceSpec("custom"),
            balance = HostProviderBalance(total = 30.0, fetchedAt = 123.0))
        val latest = BalanceSource("a", "A", provider, emptyList(), true, failedAt = 123.0)
        val older = BalanceSource("b", "B",
            provider.copy(balance = HostProviderBalance(total = 10.0, fetchedAt = 100.0)), emptyList(), false)
        val result = usageBalances(listOf(latest, older))
        val card = result.rows.values.single()
        assertEquals(30.0, card.reading.old)
        assertEquals(123.0, card.reading.at)
        assertEquals("a", card.target.hostId)
        assertEquals(emptyList<CurrencySum>(), result.page.totals)
    }

    @Test
    fun reloadingTheSameReadingDoesNotClearATimeout() {
        val old = HostProviderBalance(total = 19.0, fetchedAt = 123.0)
        val provider = HostModelProvider("p", "Provider", balanceSpec = ProviderBalanceSpec("custom"), balance = old)
        val reread = BalanceSource("a", "A", provider.copy(balance = old.copy()), emptyList(), true, failedAt = 123.0)
        assertEquals("failed", reread.reading.kind)
        val newer = provider.copy(balance = old.copy(fetchedAt = 124.0))
        assertEquals("amount", reread.copy(provider = newer).reading.kind)
        assertEquals("amount", reread.copy(failedAt = null).reading.kind)
    }

    @Test
    fun manualRefreshNamesErrorsAndTimeoutsOnly() = runTest {
        val targets = listOf("OK", "Error", "Timeout", "Missing", "Offline", "Unlimited").map {
            BalanceSource("host", "Home", HostModelProvider(id = it, name = it), emptyList(), true)
        }
        val marked = mutableSetOf<String>()
        val failures = refreshBalances(targets, { row, failed -> if (failed) marked.add(row.provider.id) }) {
            when (it.provider.id) {
                "Error" -> HostProviderBalance(error = "failed")
                "Timeout" -> {
                    delay(UsagePageCoordinator.DEFAULT_SUMMARY_TIMEOUT_MS + 1)
                    HostProviderBalance(total = 2.0)
                }
                "Offline" -> error("offline")
                "Unlimited" -> HostProviderBalance(unlimited = true)
                "Missing" -> null
                else -> HostProviderBalance(total = 12.0)
            }
        }
        assertEquals(listOf("Error", "Timeout", "Missing", "Offline"), failures)
        assertEquals(failures.toSet(), marked)
    }
}
