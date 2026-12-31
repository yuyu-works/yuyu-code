package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class QuotaRulesTest {
    @Serializable
    private data class Fixture(val now: Double, val windows: List<Window>, val sorts: List<Sort>)

    @Serializable
    private data class Window(
        val name: String, val limit: PlanLimit, val want: Expected,
        val credits: Boolean = false, val pack: Boolean = false,
    )

    @Serializable
    private data class Expected(
        val percent: Int, val reached: Boolean, val covered: Boolean, val tone: String,
        val status: String, val at: Double?, val passed: Double?, val timeMark: Boolean,
    )

    @Serializable
    private data class Sort(
        val name: String, val accounts: List<Account>, val saved: List<String>, val want: Map<String, List<String>>,
    )

    @Serializable
    private data class Account(
        val key: String, val name: String, val tier: String?, val state: String,
        val attention: String?, val expiresOn: String?, val windows: List<Row>,
    )

    @Serializable
    private data class Row(val limit: PlanLimit, val main: Boolean)

    private val fixture = Json { ignoreUnknownKeys = true }.decodeFromString<Fixture>(
        checkNotNull(javaClass.classLoader.getResource("quota-rules-cases.json")).readText(),
    )

    @Test
    fun windows() {
        for (case in fixture.windows) {
            val w = analyzeQuotaWindow(case.limit, fixture.now, case.credits, case.pack)
            val expected = case.want
            assertEquals(expected.percent, w.percent, case.name)
            assertEquals(expected.reached, w.reached, case.name)
            assertEquals(expected.covered, w.covered, case.name)
            assertEquals(expected.tone, w.tone.name.lowercase(), case.name)
            assertEquals(expected.status, w.status.name.replace("_", "").lowercase().replace("paceout", "paceOut"), case.name)
            assertEquals(expected.at, w.at, case.name)
            if (expected.passed == null) assertEquals(null, w.passed, case.name)
            else assertEquals(expected.passed, checkNotNull(w.passed), 0.00005001, case.name)
            assertEquals(expected.timeMark, w.timeMark, case.name)
        }
    }

    @Test
    fun sorts() {
        for (case in fixture.sorts) {
            val cards = case.accounts.map { a ->
                val rows = a.windows.map { analyzeQuotaWindow(it.limit, fixture.now) }
                QuotaCard(
                    a.key, a.name, a.tier, a.state, a.attention?.let { PlanAttention.valueOf(it.uppercase()) },
                    a.expiresOn, rows, rows.filterIndexed { index, _ -> a.windows[index].main },
                )
            }
            for (mode in QuotaSort.entries) {
                val order = sortQuotaCards(cards, mode, fixture.now, case.saved).map { it.key }
                assertEquals(case.want.getValue(mode.name.lowercase()), order, case.name + mode)
            }
        }
    }

    @Test
    fun movingVisibleAccountsKeepsOfflineSlots() {
        val saved = listOf("a", "offline", "b")
        val visible = listOf("a", "b", "c")
        assertEquals(listOf("c", "offline", "a", "b"), reorderCardKeys(visible, saved, 2, 0))
        assertEquals(saved, reorderCardKeys(visible, saved, -1, 0))
    }
}
