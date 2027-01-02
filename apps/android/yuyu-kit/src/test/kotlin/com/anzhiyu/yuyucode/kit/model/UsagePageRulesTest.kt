package com.anzhiyu.yuyucode.kit.model

import java.time.ZoneOffset
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class UsagePageRulesTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val fixture = json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResource("usage-page-cases.json")).readText(),
    ).jsonObject
    private val now = fixture.getValue("now").jsonPrimitive.double
    private val zone = ZoneOffset.ofTotalSeconds(fixture.getValue("offset").jsonPrimitive.int * 60)

    private inline fun <reified T> JsonObject.read(key: String): T = json.decodeFromJsonElement(getValue(key))
    private fun cases(key: String) = fixture.getValue(key).jsonArray.map { it.jsonObject }
    private fun JsonObject.accounts() = read<List<PageAccount>>("accounts")

    @Test
    fun copilotRequestsAreNotACodexBudget() {
        val requests = PlanLimit("monthly", "Requests", 100.0, state = PlanLimit.State.REACHED,
            amount = PlanAmount(100.0, 100.0, "requests"))
        val budget = requests.copy(amount = PlanAmount(100.0, 100.0, "USD"))
        assertEquals(false, requests.isEnterpriseBudget("copilot", "Enterprise"))
        assertEquals(false, budget.isEnterpriseBudget("codex", "Pro"))
        assertEquals(true, budget.isEnterpriseBudget("codex", "Enterprise"))
        assertEquals(true, budget.copy(window = "budget").isEnterpriseBudget("codex", "Enterprise (Automation)"))
        val window = PageWindow("Requests", null, 100, true, false, true, null, null,
            enterpriseBudget = requests.isEnterpriseBudget("copilot", "Enterprise"))
        assertNull(accountWith(window).blockedBudget)
    }

    @Test
    fun budgetLeadsButRecoveryWaitsForEveryBlockingWindow() {
        val week = PageWindow("7d", 10080, 100, true, false, false, now + 3 * 86_400_000, null)
        val budget = PageWindow("Monthly budget", null, 100, true, false, true, now + 3_600_000, null,
            enterpriseBudget = true)
        val account = accountWith(week, budget)
        assertEquals(budget, account.statusWindow)
        assertEquals(week.resetsAt, account.backAt)
        assertEquals(week.resetsAt, account.line.at)
        assertNull(accountWith(week.copy(resetsAt = null), budget).backAt)
        assertNull(accountWith(week, budget.copy(resetsAt = null)).backAt)
        assertEquals(budget.resetsAt, accountWith(week.copy(covered = true), budget).backAt)
    }

    @Test
    fun blockedBudgetOverridesHealthyWeeklyQuota() {
        val week = PageWindow("7d", 10080, 10, false, false, false, now + 1000, null)
        val budget = PageWindow("Monthly budget", null, 100, true, false, true, now + 5000, null,
            enterpriseBudget = true)
        val account = accountWith(week, budget)
        assertEquals(budget, account.statusWindow)
        assertEquals("allUsed", pageTitle(listOf(account)).big.kind)
        assertEquals(budget.resetsAt, account.backAt)
        assertEquals(week, accountWith(week, budget.copy(covered = true)).statusWindow)
        assertEquals(week, accountWith(week, budget.copy(reached = false)).statusWindow)
        assertEquals(week, account.copy(groups = listOf(PageGroup("main", null, listOf(week)),
            PageGroup("extra", null, listOf(budget)))).statusWindow)
    }

    @Test
    fun accountStatesAndWindows() {
        for (c in cases("accounts")) {
            val a = c.read<PageAccount>("account")
            val want = c.getValue("want").jsonObject
            val label = c["name"].toString()
            assertEquals(want.read<String>("kind"), a.kind, label)
            assertEquals(want["cell"], a.shade?.let { JsonPrimitive(it) } ?: JsonPrimitive(a.kind), label)
            val rings = a.rings()
            assertEquals(want.read<PageRings>("rings"), rings.copy(show = rings.show.map { it.copy(source = null) }), label)
            assertEquals(want.read<PageLine>("line"), a.line, label)
            assertEquals(want.read<Double?>("back"), a.backAt.takeIf { a.kind == "used" }, label)
        }
    }

    private fun accountWith(vararg windows: PageWindow) = PageAccount(
        "work", "codex", null, "ready", null, listOf(PageGroup("main", null, windows.toList())),
    )

    @Test
    fun statusUsesLastRecoveryWhenBothWindowsAreExhausted() {
        val short = PageWindow("5h", 300, 100, true, false, false, now + 3_600_000, null)
        val week = PageWindow("7d", 10080, 100, true, false, false, now + 72_000_000, null)
        val account = accountWith(short, week)
        assertEquals(short, account.fullest)
        assertEquals(week, account.statusWindow)
        assertEquals(PageLine("back", week.name, week.resetsAt), account.line)
    }

    @Test
    fun statusUsesEarlyExhaustionEvenWhenAnotherWindowIsFuller() {
        val short = PageWindow("5h", 300, 80, false, false, false, now + 3_600_000, null)
        val week = PageWindow("7d", 10080, 74, false, false, false, now + 72_000_000, now + 36_000_000)
        val account = accountWith(short, week)
        assertEquals(short, account.fullest)
        assertEquals(week, account.statusWindow)
        assertEquals(PageLine("early", week.name, week.runsOutAt), account.line)
    }

    @Test
    fun exhaustedWindowsUseStatusInsteadOfPercentInEitherMode() {
        val window = PageWindow("week", 10080, 73, false, false, false, null, null)
        assertEquals(73, window.displayPercent(false))
        assertEquals(27, window.displayPercent(true))
        assertEquals(100, window.copy(percent = 0).displayPercent(true))
        for (left in listOf(false, true)) {
            assertNull(window.copy(reached = true, covered = true).displayPercent(left))
            assertNull(window.copy(percent = 100).displayPercent(left))
        }
    }

    @Test
    fun cardNumbersAndOrder() {
        for (c in cases("titles")) {
            val want = c.read<PageTitle>("want")
            val actual = pageTitle(c.accounts(), c.read("left"))
            val label = c["name"].toString()
            assertEquals(want.big.count, actual.big.count, label)
            assertEquals(want.small?.count, actual.small?.count, label)
            assertEquals(want.small?.percent, actual.small?.percent, label)
            assertEquals(want.small?.stopped, actual.small?.stopped, label)
            assertEquals(want.small?.login, actual.small?.login, label)
            assertEquals(want.small?.soon, actual.small?.soon, label)
            assertEquals(want.small?.reading, actual.small?.reading, label)
            assertEquals(want.small?.failed, actual.small?.failed, label)
            val need = pageCounts(c.accounts()).getValue("need")
            assertEquals(need, if (actual.big.kind == "need") actual.big.count else 0, label)
        }
        for (c in cases("orders")) {
            val want = c.getValue("want").jsonObject
            assertEquals(want.read<List<String>>("ids"), pageOrder(c.accounts()).map { it.id })
            assertEquals(want.read<Map<String, Int>>("count"), pageCounts(c.accounts()))
        }
        for (c in cases("agents")) {
            assertEquals(c.read<List<PageAgent>>("want"), pageAgents(c.accounts(), c.read("max")))
        }
    }

    @Test
    fun resetGroupsKeepRowOrderAndSkipEmptyPeriods() {
        val start = 0.0
        fun row(id: String, vararg hours: Int?) = accountWith(*hours.map {
            PageWindow("quota", null, 100, true, false, false, it?.times(3_600_000.0), null)
        }.toTypedArray()).copy(id = id)
        val rows = listOf(row("unknown", null), row("both", 1, 24), row("three", 3),
            row("one", 1), row("two", 2), accountWith())
        val groups = resetGroups(rows, start, ZoneOffset.UTC) { it }
        assertEquals(listOf(0, 1, 3, 5), groups.keys.toList())
        assertEquals(listOf(listOf("one"), listOf("three", "two"), listOf("both"), listOf("unknown")),
            groups.values.map { group -> group.map { it.id } })
    }

    @Test
    fun gridAndCalendar() {
        for (c in cases("steps")) assertEquals(c.read<Int>("want"), usageStep(c.read("percent")))
        for (c in cases("fits")) {
            assertEquals(c.read<PageFit?>("want"), fitCells(c.read("counts"), c.read("width"),
                c.read("height"), c.read("from"), c.read("min"), c.read("between")))
        }
        for (c in cases("resetSlots")) {
            assertEquals(c.read<Int>("want"), resetSlot(c.read("at"), c.read("now"), zone))
        }
        for (c in cases("resetRows")) {
            assertEquals(c.read<List<ResetRow>>("want"), resetRows(c.accounts(), now, zone))
        }
        for (c in cases("dueSlots")) {
            assertEquals(c.read<Int>("want"), dueSlot(c.read("attention"), c.read("days")))
        }
    }

    @Serializable
    private data class Provider(val id: String, val local: Boolean = false, val reader: String? = null, val balance: HostProviderBalance? = null) {
        fun reading() = usageMoney(local, reader, balance)
    }

    @Test
    fun balanceCardKeepsTotalsWhenAnotherProviderNeedsAttention() {
        val page = balancePage(mapOf(
            "empty" to UsageMoney("out", 0.0, "USD"),
            "credit" to UsageMoney("amount", 41.27, "USD"),
            "cash" to UsageMoney("amount", 94.72, "CNY"),
        ), setOf("empty", "credit", "cash"))
        assertEquals(1, page.needs)
        assertEquals(listOf(CurrencySum("CNY", 94.72), CurrencySum("USD", 41.27)), page.title.sums)
    }

    @Test
    fun providerReadings() {
        for (c in cases("balances")) {
            val provider = c.read<Provider>("provider")
            assertEquals(c.read<UsageMoney>("want"), provider.reading(), c["name"].toString())
        }
        for (c in cases("balancePages")) {
            val providers = c.read<List<Provider>>("providers")
            val want = c.read<BalancePage>("want")
            val remote = providers.filterNot { it.local }
            val wallets = remote.filter { balanceScope(it.reader, it.balance) == BalanceScope.ACCOUNT }
            val page = balancePage(remote.associate { it.id to it.reading() }, wallets.map { it.id }.toSet())
            assertEquals(want.title, page.title)
            assertEquals(want.needs, page.needs)
            assertEquals(want.order, page.order)
        }
    }

    @Serializable
    private data class Synced(val host: String, val online: Boolean, val provider: HostModelProvider)

    @Serializable
    private data class Added(
        val cards: List<UsageMoney>, val kind: String, val sums: List<CurrencySum>, val failed: Int, val separate: Boolean,
    )

    @Test
    fun balancesOfSeveralComputers() {
        for (c in cases("balanceAccounts")) {
            val result = usageBalances(c.read<List<Synced>>("sources").map {
                BalanceSource(it.host, it.host, it.provider, emptyList(), it.online)
            })
            val title = result.page.title
            val kind = if (result.hasSeparateBalances && title.sums.isEmpty()) "separate" else title.kind
            val cards = result.page.order.cards.map { result.rows.getValue(it).reading }
            assertEquals(c.read<Added>("want"),
                Added(cards, kind, title.sums, title.failed, result.hasSeparateBalances), c["name"].toString())
        }
    }

    @Test
    fun pagesAndColors() {
        for (c in cases("secondTab")) {
            assertEquals(c.read<String>("want"), secondUsageTab(c.read("plans"), c.read("providers"), c.read("last")))
        }
        for (c in cases("colors")) {
            assertEquals(c.read<List<UsageSeries>>("want"), usageSeries(c.read("seen")))
        }
    }
}
