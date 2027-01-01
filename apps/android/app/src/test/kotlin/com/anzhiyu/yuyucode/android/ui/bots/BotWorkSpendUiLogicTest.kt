package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotChanges
import com.anzhiyu.yuyucode.kit.model.BotHostTarget
import com.anzhiyu.yuyucode.kit.model.BotSpend
import com.anzhiyu.yuyucode.kit.model.BotWorkModel
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.SessionSpend
import com.anzhiyu.yuyucode.kit.remote.BOT_WORK_SPEND_FEATURE
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class BotWorkSpendUiLogicTest {

    private val previousLocale = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = previousLocale
    }

    private fun sampleHostState(): HostUiState {
        val modelOpt = ConfigOption(
            id = "model",
            name = "Model",
            category = ConfigOption.Category.MODEL,
            type = "select",
            value = ConfigValue.Text("claude-sonnet-4-5"),
            choices = listOf(
                ConfigOption.Choice("claude-haiku-4-5", "Claude Haiku 4.5"),
                ConfigOption.Choice("claude-sonnet-4-5", "Claude Sonnet 4.5"),
            ),
        )
        val effortOpt = ConfigOption(
            id = "effort",
            name = "Reasoning effort",
            category = ConfigOption.Category.THOUGHT_LEVEL,
            type = "select",
            value = ConfigValue.Text("medium"),
            choices = listOf(
                ConfigOption.Choice("low", "Low"),
                ConfigOption.Choice("medium", "Medium"),
                ConfigOption.Choice("high", "High"),
            ),
        )
        return HostUiState(
            id = "h1",
            name = "Studio",
            agents = listOf(
                AgentStatus(id = "claude-code", name = "Claude Code", state = "ready"),
                AgentStatus(id = "codex", name = "Codex", state = "ready"),
            ),
            agentOptions = listOf(
                AgentOptions(
                    agentId = "claude-code",
                    config = listOf(modelOpt, effortOpt),
                    observedAt = 1.0,
                ),
            ),
        )
    }

    @Test
    fun `Bot work model summary and edits cover default, set, model switch, and reset in both languages`() {
        val hostState = sampleHostState()

        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("跟主对话一样", botWorkModelSummary(hostState, null))
        assertEquals("派出去的活", YuyuStrings.t("Dispatched work (Bot)"))
        assertEquals(
            "默认跟主对话一样，想省一点可以换个便宜的",
            YuyuStrings.t("Same as main chat by default. Pick a cheaper one to save."),
        )
        assertEquals("Bot 主对话闲下来先压缩", YuyuStrings.t("Compact Bot main chat while idle"))

        YuyuStrings.currentLocale = "en"
        assertEquals("Same as main chat", botWorkModelSummary(hostState, null))
        assertEquals("Dispatched work", YuyuStrings.t("Dispatched work (Bot)"))
        assertEquals("Compact Bot main chat while idle", YuyuStrings.t("Compact Bot main chat while idle"))

        val selectedAgent = botWorkModelAgentSelectionChanges(current = null, agentId = "claude-code")
        assertEquals(BotChanges(work = BotWorkModel("claude-code", null, null)), selectedAgent)
        assertNull(botWorkModelAgentSelectionChanges(current = selectedAgent!!.work, agentId = "claude-code"))

        val lowOnly = ConfigOption(
            id = "effort",
            name = "Reasoning effort",
            category = ConfigOption.Category.THOUGHT_LEVEL,
            type = "select",
            value = ConfigValue.Text("low"),
            choices = listOf(ConfigOption.Choice("low", "Low")),
        )
        val withHighEffort = BotWorkModel("claude-code", "claude-sonnet-4-5", "high")
        // Switching to a model that does not support "high" clears effort in the full work payload.
        assertEquals(
            BotChanges(work = BotWorkModel("claude-code", "claude-haiku-4-5", null)),
            botWorkModelModelSelectionChanges(withHighEffort, "claude-haiku-4-5", lowOnly),
        )
        // Switching to a model that supports "low" keeps it.
        val withLowEffort = BotWorkModel("claude-code", "claude-sonnet-4-5", "low")
        assertEquals(
            BotChanges(work = BotWorkModel("claude-code", "claude-haiku-4-5", "low")),
            botWorkModelModelSelectionChanges(withLowEffort, "claude-haiku-4-5", lowOnly),
        )
        // Returning model to Agent default clears both model and effort.
        assertEquals(
            BotChanges(work = BotWorkModel("claude-code", null, null)),
            botWorkModelModelSelectionChanges(withLowEffort, null, null),
        )
        // Changing effort sends the complete work object.
        assertEquals(
            BotChanges(work = BotWorkModel("claude-code", "claude-haiku-4-5", "medium")),
            botWorkModelEffortSelectionChanges(BotWorkModel("claude-code", "claude-haiku-4-5", null), "medium"),
        )
        assertEquals(
            "Claude Code · Claude Haiku 4.5 · Medium",
            botWorkModelSummary(hostState, BotWorkModel("claude-code", "claude-haiku-4-5", "medium")),
        )

        // Resetting back to "Same as main chat" sends explicit clearWork = true (`work: null`).
        assertEquals(BotChanges(clearWork = true), botWorkModelResetChanges(withLowEffort))
        assertNull(botWorkModelResetChanges(null))
    }

    @Test
    fun `BotSpend formats single currency, multi-currency, unpriced tokens, empty, and missing hosts`() {
        // 1. Single currency (USD)
        val single = BotSpend(
            chat = SessionSpend(costs = mapOf("USD" to 8.1), tokens = 120_000L, unpricedTokens = 0L),
            work = SessionSpend(costs = mapOf("USD" to 4.2), tokens = 60_000L, unpricedTokens = 0L),
        )
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals(
            BotSpendDisplay(amountSegments = listOf("今天 $12.30", "对话 $8.10", "派出去的活 $4.20")),
            formatBotSpendDisplay(single),
        )
        YuyuStrings.currentLocale = "en"
        assertEquals(
            BotSpendDisplay(amountSegments = listOf("Today $12.30", "Chat $8.10", "Work $4.20")),
            formatBotSpendDisplay(single),
        )

        // 2. Multi-currency stays separate, never summed across currencies.
        val multi = BotSpend(
            chat = SessionSpend(costs = mapOf("USD" to 8.1), tokens = 100_000L),
            work = SessionSpend(costs = mapOf("CNY" to 12.0, "USD" to 2.0), tokens = 80_000L),
        )
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals(
            BotSpendDisplay(amountSegments = listOf("今天 ¥12.00 + $10.10", "对话 $8.10", "派出去的活 ¥12.00 + $2.00")),
            formatBotSpendDisplay(multi),
        )

        // 3. Unpriced models show token counts and never $0.00 or 0 currency.
        val unpriced = BotSpend(
            chat = SessionSpend(costs = mapOf("USD" to 0.0), tokens = 125_000L, unpricedTokens = 125_000L),
            work = SessionSpend(),
        )
        YuyuStrings.currentLocale = "zh-CN"
        val zhUnpriced = formatBotSpendDisplay(unpriced)
        assertEquals(BotSpendDisplay(amountSegments = listOf("今天 125.0K token", "对话 125.0K token")), zhUnpriced)
        assertTrue(zhUnpriced.amountSegments.none { "$0" in it || "¥0" in it })
        YuyuStrings.currentLocale = "en"
        assertEquals(
            BotSpendDisplay(amountSegments = listOf("Today 125.0K tokens", "Chat 125.0K tokens")),
            formatBotSpendDisplay(unpriced),
        )

        // 4. Mixed priced + unpriced keeps both visible.
        val mixed = BotSpend(
            chat = SessionSpend(costs = mapOf("USD" to 3.5), tokens = 200_000L, unpricedTokens = 40_000L),
        )
        YuyuStrings.currentLocale = "en"
        assertEquals(
            BotSpendDisplay(amountSegments = listOf("Today $3.50 + 40.0K tokens", "Chat $3.50 + 40.0K tokens")),
            formatBotSpendDisplay(mixed),
        )

        // 5. Empty spend with no missing hosts hides the entire block.
        assertTrue(formatBotSpendDisplay(BotSpend.EMPTY).isEmpty)

        // 6. Missing hosts: one computer and multiple computers, both with amounts and alone without amounts.
        val resolved: (String) -> String = { raw ->
            resolveMissingSpendHostName(
                raw = raw,
                knownHostNamesById = mapOf("h2" to "Mac mini"),
                botTargets = listOf(BotHostTarget(hostId = "h3", name = "Workstation")),
            )
        }

        // 6a. One missing computer alongside amounts keeps the amount line separate from the note below.
        val oneMissingWithSpend = single.copy(missingHosts = listOf("h3"))
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals(
            BotSpendDisplay(
                amountSegments = listOf("今天 $12.30", "对话 $8.10", "派出去的活 $4.20"),
                missingNote = "Workstation 那边花的没算进来",
            ),
            formatBotSpendDisplay(oneMissingWithSpend, resolved),
        )
        YuyuStrings.currentLocale = "en"
        assertEquals(
            BotSpendDisplay(
                amountSegments = listOf("Today $12.30", "Chat $8.10", "Work $4.20"),
                missingNote = "Spend on Workstation isn’t included",
            ),
            formatBotSpendDisplay(oneMissingWithSpend, resolved),
        )

        // 6b. Multiple missing computers alongside amounts.
        val manyMissingWithSpend = single.copy(missingHosts = listOf("h2", "Linux Box"))
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals(
            BotSpendDisplay(
                amountSegments = listOf("今天 $12.30", "对话 $8.10", "派出去的活 $4.20"),
                missingNote = "Mac mini 等 2 台电脑那边花的没算进来",
            ),
            formatBotSpendDisplay(manyMissingWithSpend, resolved),
        )
        YuyuStrings.currentLocale = "en"
        assertEquals(
            BotSpendDisplay(
                amountSegments = listOf("Today $12.30", "Chat $8.10", "Work $4.20"),
                missingNote = "Spend on 2 computers, including Mac mini, isn’t included",
            ),
            formatBotSpendDisplay(manyMissingWithSpend, resolved),
        )

        // 6c. Missing hosts with zero local spend show only the note (no amounts, no Today, no $0).
        val oneMissingOnly = BotSpend(missingHosts = listOf("h2"))
        YuyuStrings.currentLocale = "zh-CN"
        val zhOneMissingOnly = formatBotSpendDisplay(oneMissingOnly, resolved)
        assertFalse(zhOneMissingOnly.isEmpty)
        assertTrue(zhOneMissingOnly.amountSegments.isEmpty())
        assertEquals("Mac mini 那边花的没算进来", zhOneMissingOnly.missingNote)
        YuyuStrings.currentLocale = "en"
        val enOneMissingOnly = formatBotSpendDisplay(oneMissingOnly, resolved)
        assertTrue(enOneMissingOnly.amountSegments.isEmpty())
        assertEquals("Spend on Mac mini isn’t included", enOneMissingOnly.missingNote)

        val manyMissingOnly = BotSpend(missingHosts = listOf("h2", "Linux Box", "h3"))
        YuyuStrings.currentLocale = "zh-CN"
        val zhManyMissingOnly = formatBotSpendDisplay(manyMissingOnly, resolved)
        assertTrue(zhManyMissingOnly.amountSegments.isEmpty())
        assertEquals("Mac mini 等 3 台电脑那边花的没算进来", zhManyMissingOnly.missingNote)
        YuyuStrings.currentLocale = "en"
        val enManyMissingOnly = formatBotSpendDisplay(manyMissingOnly, resolved)
        assertTrue(enManyMissingOnly.amountSegments.isEmpty())
        assertEquals("Spend on 3 computers, including Mac mini, isn’t included", enManyMissingOnly.missingNote)
    }

    @Test
    fun `spend line wraps at segment boundaries without truncation`() {
        val segments = listOf("今天 $12.30", "对话 $8.10", "派出去的活 $4.20")
        assertEquals(
            listOf("今天 $12.30 · 对话 $8.10 · 派出去的活 $4.20"),
            wrapSpendSegmentsToLines(segments, maxWidthPx = 40) { it.length },
        )
        assertEquals(
            listOf("今天 $12.30 · 对话 $8.10", "派出去的活 $4.20"),
            wrapSpendSegmentsToLines(segments, maxWidthPx = 22) { it.length },
        )
    }

    @Test
    fun `today range matches local half-open midnight bounds including DST transitions`() {
        val ny = ZoneId.of("America/New_York")
        // Spring forward day: 23 hours
        val springMs = ZonedDateTime.of(2026, 3, 8, 12, 0, 0, 0, ny).toInstant().toEpochMilli()
        val (springFrom, springTo) = botSpendTodayRange(springMs, ny)
        assertEquals(23L * 3_600_000L, springTo - springFrom)

        // Fall back day: 25 hours (within host's 25h max spendRange)
        val fallMs = ZonedDateTime.of(2026, 11, 1, 12, 0, 0, 0, ny).toInstant().toEpochMilli()
        val (fallFrom, fallTo) = botSpendTodayRange(fallMs, ny)
        assertEquals(25L * 3_600_000L, fallTo - fallFrom)
    }

    @Test
    fun `poll controller fetches on open, polls at most once per minute, stops on leave, keeps last value on error, and isolates hosts and Bots`() = runTest {
        val utc = ZoneId.of("UTC")
        var clockMs = ZonedDateTime.of(2027, 1, 1, 10, 0, 0, 0, utc).toInstant().toEpochMilli()
        val controller = BotSpendPollController(
            pollIntervalMs = 60_000L,
            nowMs = { clockMs },
            zoneId = { utc },
        )

        // Unsupported host never issues a fetch.
        var calls = 0
        controller.start(this, hostId = "h1", botId = "b1", supported = false, online = true) { _, _ ->
            calls++
            Result.success(BotSpend.EMPTY)
        }
        runCurrent()
        assertEquals(0, calls)
        assertNull(controller.state.value.spend)

        // Supported online host fetches immediately and at most once per minute; errors keep last reading.
        val firstSpend = BotSpend(chat = SessionSpend(costs = mapOf("USD" to 5.0), tokens = 50_000L))
        val secondSpend = BotSpend(chat = SessionSpend(costs = mapOf("USD" to 7.5), tokens = 75_000L))
        var attempt = 0
        controller.start(this, hostId = "h1", botId = "b1", supported = true, online = true) { _, _ ->
            attempt++
            when (attempt) {
                1 -> Result.success(firstSpend)
                2 -> Result.failure(RuntimeException("temporary offline"))
                else -> Result.success(secondSpend)
            }
        }
        runCurrent()
        assertEquals(1, attempt)
        assertEquals(firstSpend, controller.state.value.spend)

        // Before 60s elapses, no second request fires.
        clockMs += 59_000L
        advanceTimeBy(59_000L)
        runCurrent()
        assertEquals(1, attempt)

        // At 60s, second request fails silently and preserves firstSpend.
        clockMs += 1_000L
        advanceTimeBy(1_000L)
        runCurrent()
        assertEquals(2, attempt)
        assertEquals(firstSpend, controller.state.value.spend)

        // At 120s, third request succeeds and updates the value.
        clockMs += 60_000L
        advanceTimeBy(60_000L)
        runCurrent()
        assertEquals(3, attempt)
        assertEquals(secondSpend, controller.state.value.spend)

        // Going offline stops polling while keeping the same Bot's reading for today.
        controller.start(this, hostId = "h1", botId = "b1", supported = true, online = false) { _, _ ->
            attempt++
            Result.success(BotSpend.EMPTY)
        }
        clockMs += 120_000L
        advanceTimeBy(120_000L)
        runCurrent()
        assertEquals(3, attempt)
        assertEquals(secondSpend, controller.state.value.spend)

        // Switching Bot immediately clears prior Bot's data and rejects late replies from the previous Bot.
        val slowBotA = CompletableDeferred<Result<BotSpend?>>()
        val botBSpend = BotSpend(work = SessionSpend(costs = mapOf("USD" to 2.0), tokens = 20_000L))
        controller.start(this, hostId = "h1", botId = "bA", supported = true, online = true) { _, _ ->
            slowBotA.await()
        }
        runCurrent()
        assertNull(controller.state.value.spend)

        controller.start(this, hostId = "h1", botId = "bB", supported = true, online = true) { _, _ ->
            Result.success(botBSpend)
        }
        runCurrent()
        assertEquals("bB", controller.state.value.botId)
        assertEquals(botBSpend, controller.state.value.spend)

        // Late completion from bA cannot leak into bB.
        slowBotA.complete(Result.success(firstSpend))
        runCurrent()
        assertEquals("bB", controller.state.value.botId)
        assertEquals(botBSpend, controller.state.value.spend)

        // Switching computer clears state immediately.
        val slowHost2 = CompletableDeferred<Result<BotSpend?>>()
        controller.start(this, hostId = "h2", botId = "bB", supported = true, online = true) { _, _ ->
            slowHost2.await()
        }
        assertEquals("h2", controller.state.value.hostId)
        assertNull(controller.state.value.spend)

        // Leaving the page stops polling cleanly even with an in-flight request.
        controller.stop()
        slowHost2.complete(Result.success(firstSpend))
        advanceTimeBy(180_000L)
        runCurrent()
        assertNull(controller.state.value.spend)
    }

    @Test
    fun `poll controller clears yesterday spend after local midnight`() = runTest {
        val utc = ZoneId.of("UTC")
        var clockMs = ZonedDateTime.of(2027, 1, 1, 23, 59, 45, 0, utc).toInstant().toEpochMilli()
        val controller = BotSpendPollController(
            pollIntervalMs = 60_000L,
            nowMs = { clockMs },
            zoneId = { utc },
        )
        val yesterdaySpend = BotSpend(chat = SessionSpend(costs = mapOf("USD" to 9.0), tokens = 90_000L))
        val seenRanges = mutableListOf<Pair<Long, Long>>()
        controller.start(this, hostId = "h1", botId = "b1", supported = true, online = true) { from, to ->
            seenRanges += from to to
            if (seenRanges.size == 1) {
                Result.success(yesterdaySpend)
            } else {
                Result.failure(RuntimeException("midnight transient error"))
            }
        }
        runCurrent()
        assertEquals(1, seenRanges.size)
        assertEquals(yesterdaySpend, controller.state.value.spend)

        // Advance 15 seconds across midnight; controller wakes up, clears yesterday's spend, and queries the new day.
        clockMs += 15_000L
        advanceTimeBy(15_000L)
        runCurrent()
        assertEquals(2, seenRanges.size)
        assertEquals(seenRanges[0].second, seenRanges[1].first)
        assertNull(controller.state.value.spend)
        controller.stop()
    }

    @Test
    fun `HostModel tracks bot-work-spend feature and blocks work or spend calls on older hosts`() = runTest {
        val channel = FixtureChannel(
            features = setOf("image-refs"),
            fallback = { _, _ -> JsonNull },
        )
        channel.respondJson("host.info", """{"name":"Studio","version":"0.2.20","system":"macOS"}""")
        channel.respondJson("agents.list", "[]")
        channel.respondJson("agents.options", "[]")
        channel.respondJson("projects.list", "[]")
        channel.respondJson("sessions.list", "[]")
        channel.respondJson("tasks.list", "[]")
        channel.respondJson("bots.list", """{"bots":[],"requests":[],"channels":[]}""")

        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 3 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
            nowMs = { 10_000L },
        )
        try {
            runCurrent()
            assertFalse(host.state.value.supportsBotWorkSpend)
            channel.clearRecorded()

            val spendLegacy = host.botSpend("b1", from = 0L, to = 86_400_000L)
            assertTrue(spendLegacy.isSuccess)
            assertNull(spendLegacy.getOrNull())
            assertTrue(channel.recorded.isEmpty())

            val workLegacy = host.updateBot("b1", BotChanges(work = BotWorkModel("codex", null, null)))
            assertTrue(workLegacy.isFailure)
            val err = workLegacy.exceptionOrNull() as? HostRpcException
            assertNotNull(err)
            assertEquals("unsupported", err!!.code)
            assertTrue(channel.recorded.isEmpty())

            host.handleChannelMessage(ChannelMessage.Features(setOf(BOT_WORK_SPEND_FEATURE)))
            assertTrue(host.state.value.supportsBotWorkSpend)

            host.handleChannelMessage(ChannelMessage.Closing(ClosingReason.REMOVED))
            assertFalse(host.state.value.supportsBotWorkSpend)
        } finally {
            host.stop()
        }
    }
}
