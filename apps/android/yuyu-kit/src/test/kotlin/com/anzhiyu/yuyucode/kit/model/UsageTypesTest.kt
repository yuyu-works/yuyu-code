package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.LocalDate
import java.time.ZoneId

class UsageTypesTest {
    @Test
    fun agentTurnsExcludeHeatmapDaysOutsideTheSelection() {
        val yesterday = TokenParts(input = 4, turns = 4)
        val today = TokenParts(input = 1, turns = 1)
        val summary = UsageSummary(days = listOf(
            DayUsage(0, "a", yesterday), DayUsage(0, "b", yesterday), DayUsage(1, "a", today),
        ))
        val days = UsageCalendar().dayTotals(summary, listOf(0.0, 100.0, 200.0), null)
        val rows = UsageCalendar.agentRows(summary, null, UsageMetric.REQUESTS, UsageScope.KETTU,
            days, DayRange(100.0, 200.0))
        assertEquals("a", rows.single().key)
        assertEquals(1.0, rows.single().value)
        assertEquals(2, days.first().agentParts.size)
    }

    @Test
    fun oneTurnAcrossTwoModelsCountsOnceForItsAgent() {
        val parts = TokenParts(input = 1, turns = 1, requests = 1)
        val summary = UsageSummary(
            days = listOf(DayUsage(0, "a", parts.copy(input = 2, requests = 2)), DayUsage(0, "b", parts)),
            models = listOf(ModelUsage("a", "x", parts), ModelUsage("a", "y", parts)),
        )
        val days = UsageCalendar().dayTotals(summary, listOf(0.0, 100.0), "a")
        val range = DayRange(0.0, 100.0)
        val metric = UsageMetric.REQUESTS
        assertEquals(1.0, UsageCalendar.agentRows(summary, "a", metric, UsageScope.KETTU, days, range).single().value)
        assertEquals(listOf(1.0, 1.0), UsageCalendar.modelRows(summary, "a", metric, UsageScope.KETTU).map { it.value })
        assertEquals(2.0, UsageCalendar.agentRows(summary, "a", metric, UsageScope.COMPUTER, days, range).single().value)
    }

    @Test
    fun subscriptionSourcesUseDifferentClocksForWindowsAndDates() {
        val user = AgentStatus.Subscription.Day("2026-12-31", "user", 300.0)
        val exact = user.copy(day = "2027-01-01", source = "exact", checkedAt = 20.0)
        val account = AgentAccount("account", "Work", "a@example.invalid")
        val a = AgentStatus("codex", "A", "ready", account = account, signIn = "signed-in",
            limits = listOf(PlanLimit("7d", "Weekly", 87.0, observedAt = 200.0)),
            subscription = AgentStatus.Subscription(user, renews = true, renewsSet = true, routines = 2))
        val b = a.copy(id = "codex~2", limits = emptyList(), limitsError = "timeout",
            subscription = AgentStatus.Subscription(exact, stopped = AgentStatus.Subscription.Stopped(9.0), bots = 1))
        val c = b.copy(id = "codex~3", limitsError = null, credentialExpired = true,
            subscription = AgentStatus.Subscription(exact.copy(checkedAt = 8.0)))
        val hosts = listOf(HostPlanSnapshot("one", listOf(a)), HostPlanSnapshot("two", listOf(b, c)))
        val combined = summarizePlanLimitSources(hosts).single()
        assertEquals(3, combined.hostAgentRefs.size)
        assertEquals("one", combined.primaryHostId)
        assertEquals(200.0, combined.readAt)
        assertEquals(exact, combined.status.subscription?.date)
        assertEquals(true, combined.status.subscription?.renews)
        assertEquals(2, combined.status.subscription?.routines)
        assertEquals(1, combined.status.subscription?.bots)
        assertEquals(PlanAttention.STOPPED, combined.status.attention(LocalDate.parse("2027-01-01")))
        assertEquals(setOf("two" to b.id), combined.status.errors.keys)
        assertTrue(combined.limits.isEmpty())
        assertEquals(a.limits, combined.status.lastStoppedLimits)
        assertNull(summarizePlanLimitSources(hosts, "one", subscriptions = true).single().status.lastStoppedLimits)
        assertNull(summarizePlanLimitSources(hosts, subscriptions = false).single().status.lastStoppedLimits)
        assertEquals(a.limits, summarizePlanLimitSources(hosts, "one", subscriptions = true).single().limits)
        assertEquals(a.limits, summarizePlanLimitSources(hosts, subscriptions = false).single().limits)
        val estimate = AgentStatus.Subscription(user.copy(source = "estimated"), renews = true)
        assertEquals(user, mergeSubscriptions(listOf(estimate, requireNotNull(a.subscription)))?.date)
        val today = LocalDate.parse("2026-12-31")
        for (n in listOf(-1L, 0L, 7L, 8L)) {
            val date = user.copy(day = today.plusDays(n).toString())
            val status = PlanStatus(subscription = AgentStatus.Subscription(date))
            assertEquals(if (n in 0L..7L) PlanAttention.SOON else null, status.attention(today))
            assertNull(PlanStatus(subscription = AgentStatus.Subscription(date, true)).attention(today))
            assertEquals(PlanAttention.LOGIN, status.copy(loginRequired = true).attention(today))
        }
    }

    @Test
    fun visiblePlansIncludeFailedAndAnonymousAccountsButNotAnUnusedSignIn() {
        val account = AgentAccount("account", "Work", "a@example.invalid")
        val a = AgentStatus("codex", "A", "ready", account = account, limitsError = "timeout")
        val limit = PlanLimit("model", "Model", 80.0, models = listOf("model"))
        val provider = AgentProvider("p", "Provider", AgentProvider.Usage("ready", listOf(limit)))
        val agents = listOf(a, a.copy(id = "codex~2", account = account.copy(label = "Other")),
            a.copy(id = "b", account = account.copy(email = null)),
            a.copy(id = "c", account = account.copy(email = null)),
            AgentStatus("expired", "Expired", "ready", credentialExpired = true),
            AgentStatus("new", "New", "ready", signIn = "required"),
            AgentStatus("provider", "Providers", "ready", providers = listOf(provider)),
            AgentStatus("model", "Model", "ready", limits = listOf(limit)),
            AgentStatus("balance", "Credit", "ready", balances = listOf(ProviderBalance("USD", 1.0, "USD"))),
            AgentStatus("dated", "Dated", "ready", subscription = AgentStatus.Subscription()),
            a.copy(id = "disabled", disabled = true))
        val sources = summarizePlanLimitSources(listOf(HostPlanSnapshot("one", agents)), subscriptions = true)
        assertEquals(9, sources.size)
        assertEquals(4, sources.count { it.status.errors.isNotEmpty() })
        assertEquals(1, sources.count { it.status.loginRequired })
        assertEquals(2, sources.count { it.limits == listOf(limit) })
        assertEquals(1, sources.count { it.balances.isNotEmpty() })
    }

    @Test
    fun usageRowsExposeOnlyTheDevEcoSignInMethodAndExistingProviderIdentity() {
        val account = AgentAccount("external", "华为账号")
        val window = AgentStatus("deveco", "DevEco Code", "ready", account = account,
            limits = listOf(PlanLimit("five_hour", "5-hour", 25.0)))
        val credits = window.copy(id = "deveco~2", limits = emptyList(),
            account = account.copy(label = "HUAWEI ID", email = "private@example.invalid"),
            balances = listOf(ProviderBalance("Balance", 3.0, "credits")))
        fun source(agent: AgentStatus) =
            summarizePlanLimitSources(listOf(HostPlanSnapshot("one", listOf(agent)))).single()

        assertEquals("华为账号", source(window).listAccountLabel)
        assertEquals("HUAWEI ID", source(credits).listAccountLabel)
        assertNull(source(credits).planTier)
        assertNull(source(window.copy(id = "other")).listAccountLabel)
        assertNull(source(window.copy(account = AgentAccount("account", "Work", "private@example.invalid"))).listAccountLabel)
        assertNull(source(window.copy(account = account.copy(label = "private@example.invalid"))).listAccountLabel)

        val provider = AgentProvider("p", "Provider", AgentProvider.Usage("ready", window.limits),
            accounts = listOf(AgentProvider.Account(label = "Personal", method = "key", active = true)))
        val providerAgent = AgentStatus("opencode", "OpenCode", "ready", providers = listOf(provider))
        assertEquals("Personal", source(providerAgent).listAccountLabel)
    }

    private val utcZone = ZoneId.of("UTC")
    private val calendar = UsageCalendar(zoneId = utcZone)

    @Test
    fun preservesCurrencyBreakdownInFlattenedUsageRows() {
        val raw = """{"day":0,"agentId":"codex","input":30,"cost":2,
            "currencies":[{"currency":"USD","input":10,"cost":2},{"currency":"CNY","input":20,"cost":8}]}"""
        val row = Json.decodeFromString<DayUsage>(raw)
        val encoded = Json.encodeToString(DayUsage.serializer(), row)
        assertTrue(encoded.contains("\"currency\":\"CNY\""))
    }

    @Test
    fun aggregatesAndChartsOnlyTheSelectedCurrency() {
        val mixed = Json.decodeFromString<DayUsage>(
            """{"day":0,"agentId":"codex","input":30,"cost":99,
                "currencies":[{"currency":"USD","input":10,"cost":2},{"currency":"CNY","input":20,"cost":8}]}""",
        )
        val legacy = mixed.copy(day = 1, parts = TokenParts(input = 5, cost = 3.0))
        val unpriced = mixed.copy(day = 2, parts = TokenParts(input = 4, unpricedTokens = 4))
        val start = LocalDate.of(2026, 6, 17).atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val starts = (0..3).map { start + it * 86_400_000.0 }
        val range = DayRange(starts.first(), starts.last())
        val summary = UsageSummary(days = listOf(mixed, legacy, unpriced))

        assertEquals(listOf("USD" to 5.0, "CNY" to 8.0), summary.currencyTotals(null).pricedCurrencies.map {
            it.currency to it.parts.cost
        })
        assertEquals(listOf("USD"), UsageSummary(days = listOf(legacy)).currencyTotals(null).pricedCurrencies.map { it.currency })
        assertTrue(UsageSummary(days = listOf(unpriced)).currencyTotals(null).pricedCurrencies.isEmpty())
        for ((currency, expected) in listOf("USD" to listOf(2.0, 3.0, 0.0), "CNY" to listOf(8.0, 0.0, 0.0))) {
            val days = calendar.dayTotals(summary.selectingCost(currency), starts, null)
            val trend = calendar.trend(days, range, UsageMetric.COST)
            assertEquals(expected, trend.bars.map { it.byAgent.values.sum() })
        }
    }

    @Test
    fun sixSegmentRangesMatchMobileHiFiOrder() {
        assertEquals(
            listOf(
                UsageRange.Days(1),
                UsageRange.Days(7),
                UsageRange.Days(30),
                UsageRange.Days(90),
                UsageRange.Days(365),
                UsageRange.All,
            ),
            UsageRange.segments,
        )
    }

    @Test
    fun tokenPartsSupportSixtyFourBitTotalsForLongRanges() {
        val raw = """
            {
              "input": 1800000000,
              "output": 900000000,
              "reasoning": 150000000,
              "cacheRead": 2500000000,
              "cacheWrite": 300000000,
              "requests": 42000,
              "turns": 18000,
              "cost": 1234.56,
              "unpricedTokens": 500000000,
              "cacheSaved": 420.25
            }
        """.trimIndent()
        val decoded = Json.decodeFromString(TokenParts.serializer(), raw)
        assertEquals(5_650_000_000L, decoded.total)
        assertTrue(decoded.total > Int.MAX_VALUE.toLong())

        val doubled = decoded + decoded
        assertEquals(11_300_000_000L, doubled.total)
        assertEquals(84_000L, doubled.requests)
        assertEquals(1_000_000_000L, doubled.unpricedTokens)
    }

    @Test
    fun calendarPresetsCoverAllSixTimeRangeSheetOptions() {
        val todayMs = LocalDate.of(2026, 6, 17).atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val presets = calendar.presets(todayMs)
        assertEquals(
            listOf(
                UsagePreset.Period.YESTERDAY,
                UsagePreset.Period.THIS_WEEK,
                UsagePreset.Period.LAST_WEEK,
                UsagePreset.Period.THIS_MONTH,
                UsagePreset.Period.LAST_MONTH,
                UsagePreset.Period.THIS_YEAR,
            ),
            presets.map { it.period },
        )
        assertTrue(presets.all { it.from <= it.to })
    }

    @Test
    fun ninetyDayYearAndAllRangesComputeExactSpans() {
        val today = LocalDate.of(2026, 6, 17)
        val todayMs = today.atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val firstMs = LocalDate.of(2024, 3, 10).atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()

        val r90 = calendar.range(UsageRange.Days(90), todayMs, firstMs)
        assertEquals(90, calendar.days(r90.from, r90.to))

        val r365 = calendar.range(UsageRange.Days(365), todayMs, firstMs)
        assertEquals(365, calendar.days(r365.from, r365.to))

        val rAll = calendar.range(UsageRange.All, todayMs, firstMs)
        assertEquals(firstMs, rAll.from)
        assertTrue(calendar.days(rAll.from, rAll.to) > 800)
    }

    @Test
    fun offlineCachedUsagePageDefaultsTodayToSevenDaysAndSlicesLongRanges() {
        val today = LocalDate.of(2026, 6, 17)
        val todayMs = today.atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val yearAgoMs = today.minusDays(364).atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val fullRange = DayRange(from = yearAgoMs, to = calendar.addDays(1, todayMs))
        val starts = calendar.dayStarts(fullRange)

        val saved = UsagePageSnapshot(
            calendar = calendar,
            todayMs = todayMs,
            starts = starts,
            range = fullRange,
            summary = UsageSummary(
                days = listOf(
                    DayUsage(day = starts.lastIndex - 1, agentId = "claude", parts = TokenParts(input = 1000L)),
                    DayUsage(day = starts.lastIndex - 40, agentId = "claude", parts = TokenParts(input = 5000L)),
                ),
                first = yearAgoMs,
                agents = listOf("claude"),
            ),
            hourly = HourlyUsageSnapshot(starts = listOf(todayMs, calendar.addDays(1, todayMs)), summary = UsageSummary()),
        )

        // Switching to Today offline falls back cleanly to 7d and drops stale hourly data.
        val offlineToday = offlineCachedUsagePage(saved, UsageRange.Days(1))
        assertEquals(7, calendar.days(offlineToday.range.from, offlineToday.range.to))
        assertNull(offlineToday.hourly)

        val offline90 = offlineCachedUsagePage(saved, UsageRange.Days(90))
        assertEquals(90, calendar.days(offline90.range.from, offline90.range.to))

        val offline1y = offlineCachedUsagePage(saved, UsageRange.Days(365))
        assertEquals(365, calendar.days(offline1y.range.from, offline1y.range.to))

        val offlineAll = offlineCachedUsagePage(saved, UsageRange.All)
        assertEquals(yearAgoMs, offlineAll.range.from)
    }

    @Test
    fun mergeUsagePageSnapshotsAlignsDifferentHistorySpansByTimestamp() {
        val today = LocalDate.of(2026, 6, 17)
        val todayMs = today.atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val endMs = calendar.addDays(1, todayMs)

        // Host A has 10 days of history; Host B has only 3 days of history.
        val rangeA = DayRange(from = calendar.addDays(-9, todayMs), to = endMs)
        val startsA = calendar.dayStarts(rangeA)
        val pageA = UsagePageSnapshot(
            calendar = calendar,
            todayMs = todayMs,
            starts = startsA,
            range = rangeA,
            summary = UsageSummary(
                days = listOf(
                    DayUsage(day = 0, agentId = "claude", parts = TokenParts(input = 100L)),
                    DayUsage(day = 9, agentId = "claude", parts = TokenParts(input = 400L)),
                ),
                first = rangeA.from,
                agents = listOf("claude"),
            ),
        )

        val rangeB = DayRange(from = calendar.addDays(-2, todayMs), to = endMs)
        val startsB = calendar.dayStarts(rangeB)
        val pageB = UsagePageSnapshot(
            calendar = calendar,
            todayMs = todayMs,
            starts = startsB,
            range = rangeB,
            summary = UsageSummary(
                days = listOf(
                    DayUsage(day = 2, agentId = "claude", parts = TokenParts(input = 600L)),
                ),
                first = rangeB.from,
                agents = listOf("claude"),
            ),
        )

        val merged = mergeUsagePageSnapshots(listOf(pageA, pageB), calendar)
        assertNotNull(merged)
        val totals = merged!!.dayTotals(agent = null)
        // Day 0 (9 days ago) should keep Host A's 100 tokens untouched.
        assertEquals(100L, totals.first().total)
        // Today (last day) should sum Host A (400) + Host B (600) = 1000, aligned by timestamp.
        assertEquals(1000L, totals.last().total)
        assertEquals(rangeA.from, merged.summary.first)
    }

    @Test
    fun multiBillionUsageSummaryComputesTotalsCacheShareAndBreakdownsWithoutOverflow() {
        val today = LocalDate.of(2026, 12, 12)
        val todayMs = today.atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val range = calendar.range(UsageRange.Days(90), todayMs, null)
        val starts = calendar.dayStarts(range)

        // Cumulative cacheRead across days exceeds Int.MAX_VALUE (~2.15B) and single rows exceed 5B.
        val rawSummary = """
            {
              "days": [
                {
                  "day": 10,
                  "agentId": "claude-code",
                  "input": 639700000,
                  "output": 63400000,
                  "cacheRead": 2700000000,
                  "cacheWrite": 13900,
                  "requests": 35128,
                  "turns": 1200,
                  "cost": 1800.5,
                  "cacheSaved": 14926.0
                },
                {
                  "day": 25,
                  "agentId": "codex",
                  "input": 2400000000,
                  "output": 400000000,
                  "reasoning": 100000000,
                  "cacheRead": 5200000000,
                  "cacheWrite": 50000000,
                  "requests": 40000,
                  "turns": 1800,
                  "cost": 2577.5,
                  "cacheSaved": 20000.0
                }
              ],
              "models": [
                {
                  "agentId": "claude-code",
                  "model": "claude-opus-4-6",
                  "input": 639700000,
                  "output": 63400000,
                  "cacheRead": 2700000000,
                  "cacheWrite": 13900,
                  "requests": 35128,
                  "turns": 1200,
                  "cost": 1800.5
                },
                {
                  "agentId": "codex",
                  "model": "gpt-5.3-codex",
                  "input": 2400000000,
                  "output": 400000000,
                  "reasoning": 100000000,
                  "cacheRead": 5200000000,
                  "cacheWrite": 50000000,
                  "requests": 40000,
                  "turns": 1800,
                  "cost": 2577.5
                }
              ],
              "projects": [
                {
                  "agentId": "claude-code",
                  "project": "/work/alpha",
                  "input": 639700000,
                  "output": 63400000,
                  "cacheRead": 2700000000,
                  "cacheWrite": 13900
                },
                {
                  "agentId": "codex",
                  "project": "/work/beta",
                  "input": 2400000000,
                  "output": 400000000,
                  "reasoning": 100000000,
                  "cacheRead": 5200000000,
                  "cacheWrite": 50000000
                }
              ],
              "agents": ["claude-code", "codex"]
            }
        """.trimIndent()

        val summary = Json.decodeFromString(UsageSummary.serializer(), rawSummary)
        val dayTotals = calendar.dayTotals(summary, starts, agent = null)
        val figures = calendar.figures(dayTotals, range, UsageMetric.TOKENS, UsageScope.COMPUTER)

        val expectedTotal = 3_403_113_900L + 8_150_000_000L
        assertEquals(expectedTotal, figures.tokens)
        assertEquals(expectedTotal, figures.parts.total)
        assertEquals(7_900_000_000L, figures.parts.cacheRead)
        assertEquals(3_039_700_000L, figures.parts.input)
        assertEquals(75_128L, figures.parts.requests)

        val expectedInputSide = 3_039_700_000L + 7_900_000_000L + 50_013_900L
        val expectedCacheShare = 7_900_000_000.0 / expectedInputSide.toDouble()
        assertNotNull(figures.cacheShare)
        assertEquals(expectedCacheShare, figures.cacheShare!!, 1e-9)
        assertTrue(figures.cacheShare!! in 0.0..1.0)

        // Breakdown rows preserve 64-bit totals and compute shares summing to 1.0.
        val agents = UsageCalendar.agentRows(summary, null, UsageMetric.TOKENS, UsageScope.COMPUTER, dayTotals, range)
        assertEquals(2, agents.size)
        assertEquals(8_150_000_000L, agents[0].total)
        assertEquals(3_403_113_900L, agents[1].total)
        val shareSum = agents.sumOf { it.total.toDouble() / figures.tokens.toDouble() }
        assertEquals(1.0, shareSum, 1e-9)

        val models = UsageCalendar.modelRows(summary, agent = null, UsageMetric.TOKENS, UsageScope.COMPUTER)
        assertEquals(2, models.size)
        assertEquals(8_150_000_000L, models[0].total)

        val projects = UsageCalendar.projectRows(summary, agent = null, UsageMetric.TOKENS, UsageScope.COMPUTER)
        assertEquals(2, projects.size)
        assertEquals(expectedTotal, projects.sumOf { it.total })
    }

    @Test
    fun usageTotalAndPromptCacheDecodeMultiBillionLongCounters() {
        val rawUsageTotal = """
            {
              "total": 6400000000,
              "byAgent": {
                "claude-code": 4200000000,
                "codex": 2200000000.0
              },
              "requests": 120000,
              "turns": 45000,
              "cost": 4378.25,
              "unpricedTokens": 3100000000,
              "cacheSaved": 34926.5
            }
        """.trimIndent()
        val usageTotal = Json.decodeFromString(UsageTotal.serializer(), rawUsageTotal)
        assertEquals(6_400_000_000L, usageTotal.total)
        assertEquals(4_200_000_000L, usageTotal.byAgent["claude-code"])
        assertEquals(2_200_000_000L, usageTotal.byAgent["codex"])
        assertEquals(3_100_000_000L, usageTotal.unpricedTokens)
        assertEquals(120_000L, usageTotal.requests)
        assertEquals(45_000L, usageTotal.turns)

        val rawTokenTotals = """
            {
              "total": 6000000000,
              "input": 800000000,
              "output": 200000000,
              "cacheRead": 5000000000,
              "cacheWrite": 100000000
            }
        """.trimIndent()
        val tokenTotals = Json.decodeFromString(TokenTotals.serializer(), rawTokenTotals)
        assertEquals(6_000_000_000L, tokenTotals.total)
        assertEquals(5_000_000_000L, tokenTotals.cacheRead)

        val hit = promptCacheHitOf(tokenTotals)
        assertNotNull(hit)
        assertEquals(5_000_000_000L, hit!!.cacheRead)
        assertEquals(5_900_000_000L, hit.totalInput)
        assertEquals(5_000_000_000.0 / 5_900_000_000.0, hit.share, 1e-9)
        assertEquals(85, hit.percent)

        val rawRequestTokens = """
            {
              "input": 600000000,
              "cacheRead": 2600000000,
              "cacheWrite": 100000000,
              "output": 50000000
            }
        """.trimIndent()
        val reqTokens = Json.decodeFromString(RequestTokens.serializer(), rawRequestTokens)
        assertEquals(3_300_000_000L, reqTokens.inputTotal)
    }

    @Test
    fun figuresClampsCacheShareSafelyAgainstMalformedNegativeInputs() {
        val todayMs = LocalDate.of(2026, 12, 12).atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val range = DayRange(from = todayMs, to = calendar.addDays(1, todayMs))

        val negativeInputDay = DayTotal(
            day = todayMs,
            total = 200L,
            parts = TokenParts(input = -500L, cacheRead = 600L, output = 100L),
        )
        val figures = calendar.figures(listOf(negativeInputDay), range, UsageMetric.TOKENS, UsageScope.COMPUTER)
        assertNotNull(figures.cacheShare)
        assertEquals(1.0, figures.cacheShare!!, 1e-9)

        val negativeCacheReadDay = DayTotal(
            day = todayMs,
            total = 500L,
            parts = TokenParts(input = 800L, cacheRead = -300L),
        )
        val figuresNegCache = calendar.figures(listOf(negativeCacheReadDay), range, UsageMetric.TOKENS, UsageScope.COMPUTER)
        assertNotNull(figuresNegCache.cacheShare)
        assertEquals(0.0, figuresNegCache.cacheShare!!, 1e-9)
    }

    @Test
    fun offlineCachedUsagePageClearsStaleBreakdownsWhenRangeChangesAndPreservesWhenUnchanged() {
        val today = LocalDate.of(2026, 12, 17)
        val todayMs = today.atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val fullSpan = calendar.heatmapRange(todayMs)
        val starts = calendar.dayStarts(fullSpan)
        val range30 = calendar.range(UsageRange.Days(30), todayMs, null)

        val saved30 = UsagePageSnapshot(
            calendar = calendar,
            todayMs = todayMs,
            starts = starts,
            range = range30,
            summary = UsageSummary(
                days = listOf(
                    DayUsage(day = starts.lastIndex - 1, agentId = "claude-code", parts = TokenParts(input = 100L)),
                    DayUsage(day = starts.lastIndex - 10, agentId = "claude-code", parts = TokenParts(input = 900L)),
                ),
                clock = listOf(HourUsage(hour = 10, agentId = "claude-code", parts = TokenParts(input = 1000L))),
                models = listOf(ModelUsage(agentId = "claude-code", model = "claude-opus-4-6", parts = TokenParts(input = 1000L))),
                projects = listOf(ProjectUsage(agentId = "claude-code", project = "/work/app", parts = TokenParts(input = 1000L))),
                agents = listOf("claude-code"),
            ),
        )

        // Same range preserves range-scoped models, projects, and clock.
        val sameRange = offlineCachedUsagePage(saved30, UsageRange.Days(30))
        assertEquals(range30, sameRange.range)
        assertEquals(1, sameRange.summary.models.size)
        assertEquals(1, sameRange.summary.projects.size)
        assertEquals(1, sameRange.summary.clock.size)

        // Re-slicing 30d cache to 7d clears stale 30d models/projects/clock while keeping daily rows.
        val sliced7 = offlineCachedUsagePage(saved30, UsageRange.Days(7))
        assertEquals(7, calendar.days(sliced7.range.from, sliced7.range.to))
        assertTrue(sliced7.summary.models.isEmpty())
        assertTrue(sliced7.summary.projects.isEmpty())
        assertTrue(sliced7.summary.clock.isEmpty())
        assertEquals(2, sliced7.summary.days.size)

        // Mixed-host Today slicing (fallbackTodayToSevenDays = false) keeps exact 1-day range and preserves clock (30d clockRange matches).
        val slicedToday = offlineCachedUsagePage(
            saved = saved30,
            requestedRange = UsageRange.Days(1),
            fallbackTodayToSevenDays = false,
            todayMs = todayMs,
        )
        assertEquals(1, calendar.days(slicedToday.range.from, slicedToday.range.to))
        assertTrue(slicedToday.summary.models.isEmpty())
        assertTrue(slicedToday.summary.projects.isEmpty())
        assertEquals(1, slicedToday.summary.clock.size)
    }

    @Test
    fun hourlyMergeChecksTheWholeLocalDayAndIgnoresUnrelatedRows() {
        val local = UsageCalendar(zoneId = ZoneId.of("America/New_York"))
        val today = LocalDate.of(2026, 11, 1).atStartOfDay(local.zoneId).toInstant().toEpochMilli().toDouble()
        val range = local.range(UsageRange.Days(1), today, null)
        val starts = local.hourStarts(range)
        assertEquals(26, starts.size)
        val yesterday = local.addDays(-1, today)
        fun snapshot(tokens: Long, hour: Int, boundaries: List<Double>): UsagePageSnapshot {
            val row = DayUsage(1, "codex", TokenParts(input = tokens))
            return UsagePageSnapshot(
                local, today, listOf(yesterday, today, range.to), range, UsageSummary(days = listOf(row)),
                HourlyUsageSnapshot(boundaries, UsageSummary(days = listOf(row.copy(day = hour)))),
            )
        }
        val a = snapshot(500, 1, starts)
        val b = snapshot(200, 2, starts)
        fun merge(vararg pages: UsagePageSnapshot) =
            requireNotNull(mergeUsagePageSnapshots(pages.toList(), local, targetRange = range))
        val hours = requireNotNull(merge(a, b).hourTotals(null))
        assertEquals(500L, hours[1].total)
        assertEquals(200L, hours[2].total)

        val shifted = starts.toMutableList().apply { this[2] += 900_000.0 }
        val wrong = snapshot(200, 2, shifted)
        assertNull(merge(a, wrong).hourly)
        assertNull(merge(wrong, wrong).hourly)
        assertNull(merge(wrong).hourly)
        assertEquals(700L, merge(a, wrong).dayTotals(null).last().total)

        // The heatmap covers today but this host has usage only on the previous day.
        val idle = b.copy(summary = UsageSummary(days = listOf(b.summary.days.single().copy(day = 0))), hourly = null)
        assertEquals(500L, requireNotNull(merge(idle, a).hourTotals(null))[1].total)
    }

    @Test
    fun mergeUsagePageSnapshotsWithTargetRangeDoesNotWidenFixedRangeAndPreservesHourly() {
        val today = LocalDate.of(2026, 12, 18)
        val todayMs = today.atStartOfDay(utcZone).toInstant().toEpochMilli().toDouble()
        val yesterdayMs = calendar.addDays(-1, todayMs)
        val spanToday = calendar.heatmapRange(todayMs)
        val startsToday = calendar.dayStarts(spanToday)
        val spanYesterday = calendar.heatmapRange(yesterdayMs)
        val startsYesterday = calendar.dayStarts(spanYesterday)

        val range1d = calendar.range(UsageRange.Days(1), todayMs, null)
        val hourStarts = calendar.hourStarts(range1d)
        val onlinePage = UsagePageSnapshot(
            calendar = calendar,
            todayMs = todayMs,
            starts = startsToday,
            range = range1d,
            summary = UsageSummary(
                days = listOf(DayUsage(day = startsToday.lastIndex - 1, agentId = "codex", parts = TokenParts(input = 500L))),
                models = listOf(ModelUsage(agentId = "codex", model = "gpt-5.3-codex", parts = TokenParts(input = 500L))),
                agents = listOf("codex"),
            ),
            hourly = HourlyUsageSnapshot(
                starts = hourStarts,
                summary = UsageSummary(
                    days = listOf(DayUsage(day = 9, agentId = "codex", parts = TokenParts(input = 500L))),
                    agents = listOf("codex"),
                ),
            ),
        )

        // Offline host has a wider 7d snapshot; targetRange keeps merged snapshot strictly at Today (1d) with hourly intact.
        val offline7d = UsagePageSnapshot(
            calendar = calendar,
            todayMs = yesterdayMs,
            starts = startsYesterday,
            range = calendar.range(UsageRange.Days(7), yesterdayMs, null),
            summary = UsageSummary(
                days = listOf(DayUsage(day = startsYesterday.lastIndex - 1, agentId = "claude-code", parts = TokenParts(input = 200L))),
                agents = listOf("claude-code"),
            ),
        )

        val merged = mergeUsagePageSnapshots(listOf(onlinePage, offline7d), calendar, targetRange = range1d)
        assertNotNull(merged)
        assertEquals(range1d, merged!!.range)
        assertEquals(1, calendar.days(merged.range.from, merged.range.to))
        assertNotNull(merged.hourly)
        val figures = calendar.figures(merged.dayTotals(null), merged.range, UsageMetric.TOKENS, UsageScope.COMPUTER)
        assertEquals(500L, figures.tokens)
        assertEquals(1, figures.days)
    }

    @Test
    fun usageSummaryAndStatusDecodeNullModelAndFloatEncodedIntegers() {
        val rawSummary = """
            {
              "days": [{ "day": 2.0, "agentId": "claude-code", "input": 100 }],
              "clock": [{ "hour": 14.0, "agentId": "claude-code", "input": 100 }],
              "models": [{ "agentId": "claude-code", "model": null, "input": 100 }],
              "agents": ["claude-code"]
            }
        """.trimIndent()
        val summary = ModelJson.decodeFromString(UsageSummary.serializer(), rawSummary)
        assertEquals(2, summary.days.single().day)
        assertEquals(14, summary.clock.single().hour)
        assertEquals("", summary.models.single().model)

        val rawStatus = """
            {
              "fromComputer": true,
              "scanning": { "files": 12.0, "bytes": 4096.0, "doneFiles": 5.0, "doneBytes": 1024.0 },
              "logs": [{ "agentId": "claude-code", "rows": 250.0, "syncedAt": 1766000000000.0 }]
            }
        """.trimIndent()
        val status = ModelJson.decodeFromString(UsageStatus.serializer(), rawStatus)
        assertEquals(12, status.scanning?.files)
        assertEquals(5, status.scanning?.doneFiles)
        assertEquals(250L, status.logs.single().rows)
    }

    @Test
    fun planLimitExtraUsageIsNotReachedAndUntimedQuotaReachedIsRecognized() {
        val now = 1_700_000_000_000.0
        val extra = ModelJson.decodeFromString(
            PlanLimit.serializer(),
            """{"window":"seven_day","label":"Weekly","usedPercent":100,"resetsAt":${now + 3600000},"state":"reached","observedAt":$now,"extraUsage":true}""",
        )
        assertEquals(true, extra.extraUsage)
        assertEquals(false, extra.isReached(now))

        val untimed = ModelJson.decodeFromString(
            PlanLimit.serializer(),
            """{"window":"quota","label":"Usage","usedPercent":100,"resetsAt":null,"state":"reached","observedAt":$now}""",
        )
        assertEquals(true, untimed.isReached(now))
    }
}
