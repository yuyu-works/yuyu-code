package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.routines.routineWaitNote
import com.anzhiyu.yuyucode.android.ui.routines.routineWaitTitle
import com.anzhiyu.yuyucode.android.ui.routines.sameSettings
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.PermissionScope
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineChange
import com.anzhiyu.yuyucode.kit.model.RoutineOption
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.json.JsonNull
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineCardsTest {
    @Test
    fun routineCardsDefaultOnInDebugAndReleaseBuilds() {
        assertTrue(ROUTINE_CARDS)
        assertTrue(resolveRoutineCardsEnabled(isDebug = true))
        assertTrue(resolveRoutineCardsEnabled(isDebug = false))
    }

    @Test
    fun releaseBuildAlwaysUsesNewPageEvenWhenDebugOverrideRequestsOldPage() {
        assertTrue(resolveRoutineCardsEnabled(isDebug = false, debugOverride = false))
        assertTrue(resolveRoutineCardsEnabled(isDebug = false, debugOverride = true))
    }

    @Test
    fun debugBuildCanStillFallBackToOldPageWithExplicitFalseExtra() {
        assertFalse(resolveRoutineCardsEnabled(isDebug = true, debugOverride = false))
        assertTrue(resolveRoutineCardsEnabled(isDebug = true, debugOverride = true))
    }

    @Test
    fun standalonePresetLabelsLevelClearingAndSameSettingsFollowPermissionsRules() {
        val savedLocale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            assertEquals("Ask each time", permissionModeLabel("ask"))
            assertEquals("Accept edits", permissionModeLabel("accept-edits"))
            assertEquals("Auto", permissionModeLabel("auto"))
            assertEquals("Full access", permissionModeLabel("full-access"))
            assertEquals("custom-preset", permissionModeLabel("custom-preset"))

            YuyuStrings.currentLocale = "zh-CN"
            assertEquals("每次询问", permissionModeLabel("ask"))
            assertEquals("接受编辑", permissionModeLabel("accept-edits"))
            assertEquals("自动", permissionModeLabel("auto"))
            assertEquals("完全访问", permissionModeLabel("full-access"))

            val fullStandalone = Routine(
                id = "rt-full",
                name = "Nightly",
                prompt = "Run",
                agentId = "claude-code",
                trigger = RoutineTrigger(schedule = Schedule.STANDARD),
                scope = PermissionScope(PermissionScope.Level.COMMANDS, web = false),
                permissionMode = "full-access",
            )
            // Staying on the preset row sends nothing.
            assertNull(
                routineLevelChange(
                    fullStandalone,
                    PermissionScope.Level.COMMANDS,
                    full = false,
                    keepPreset = true,
                    fullAvailable = false,
                ),
            )
            // Picking any scope tier — including the same stored level (COMMANDS) — clears permissionMode.
            for (tier in PermissionScope.Level.entries) {
                val change = routineLevelChange(
                    fullStandalone,
                    tier,
                    full = false,
                    keepPreset = false,
                    fullAvailable = false,
                )
                assertEquals(
                    RoutineChange.Scope(
                        fullStandalone.scope.copy(level = tier),
                        botFullAccess = null,
                        clearPermissionMode = true,
                    ),
                    change,
                )
                assertEquals(JsonNull, change!!.toJsonFields()["permissionMode"])
            }
            // Without a preset, picking the same level is a no-op and picking another omits permissionMode.
            val plain = fullStandalone.copy(permissionMode = null)
            assertNull(
                routineLevelChange(
                    plain,
                    PermissionScope.Level.COMMANDS,
                    full = false,
                    keepPreset = false,
                    fullAvailable = false,
                ),
            )
            val plainEdit = routineLevelChange(
                plain,
                PermissionScope.Level.EDIT,
                full = false,
                keepPreset = false,
                fullAvailable = false,
            )!!
            assertFalse("permissionMode" in plainEdit.toJsonFields())

            // Bot routines never clear permissionMode.
            val bot = fullStandalone.copy(botId = "bot-1")
            val botRead = routineLevelChange(
                bot,
                PermissionScope.Level.READ,
                full = false,
                keepPreset = false,
                fullAvailable = true,
            )!!
            assertFalse(botRead.clearPermissionMode)
            assertFalse("permissionMode" in botRead.toJsonFields())

            // Changing permissionMode remotely invalidates sameSettings so an open sheet cannot overwrite.
            assertTrue(fullStandalone.sameSettings(fullStandalone.copy()))
            assertFalse(fullStandalone.sameSettings(fullStandalone.copy(permissionMode = "auto")))
            assertFalse(fullStandalone.sameSettings(fullStandalone.copy(permissionMode = null)))
        } finally {
            YuyuStrings.currentLocale = savedLocale
        }
    }

    @Test
    fun waitingDetailCardTitlesAndNotesMatchSpecInBothLanguages() {
        val savedLocale = YuyuStrings.currentLocale
        val zone = ZoneId.of("Asia/Shanghai")
        val now = Instant.parse("2026-12-26T16:30:00Z").toEpochMilli()
        val resetAt = Instant.parse("2026-12-27T01:00:00Z").toEpochMilli().toDouble()
        try {
            YuyuStrings.currentLocale = "en"
            val enClock = RoutineClock(now, zone, zh = false, use24 = true)
            assertEquals("Waiting for limit", routineWaitTitle(Routine.Wait.PLAN_LIMIT))
            assertEquals("Waiting for last run", routineWaitTitle(Routine.Wait.OVERLAP))
            assertEquals("Waiting for its Bot", routineWaitTitle(Routine.Wait.BOT_SLOTS))
            assertEquals("Waiting for the Bot’s daily limit to reset", routineWaitTitle(Routine.Wait.BOT_DAILY))
            assertEquals(
                "92% used · Runs once after 09:00.",
                routineWaitNote(Routine.Wait.PLAN_LIMIT, Routine.Pause("codex", "five_hour", 92.0, resetAt), enClock),
            )
            assertEquals(
                "92% used · Runs once when the plan has room again.",
                routineWaitNote(Routine.Wait.PLAN_LIMIT, Routine.Pause("codex", "five_hour", 92.0, null), enClock),
            )
            assertEquals(
                "Runs once after 09:00.",
                routineWaitNote(Routine.Wait.PLAN_LIMIT, Routine.Pause("codex", "five_hour", null, resetAt), enClock),
            )
            assertEquals(
                "Runs once when the plan has room again.",
                routineWaitNote(Routine.Wait.PLAN_LIMIT, null, enClock),
            )
            assertEquals("Runs once when the run before it ends.", routineWaitNote(Routine.Wait.OVERLAP, null, enClock))
            assertEquals("Runs once when its Bot has a free slot.", routineWaitNote(Routine.Wait.BOT_SLOTS, null, enClock))
            assertEquals("Runs once when its Bot's daily limit starts over.", routineWaitNote(Routine.Wait.BOT_DAILY, null, enClock))

            YuyuStrings.currentLocale = "zh-CN"
            val zhClock = RoutineClock(now, zone, zh = true, use24 = true)
            assertEquals("等待套餐额度", routineWaitTitle(Routine.Wait.PLAN_LIMIT))
            assertEquals("等待上次运行结束", routineWaitTitle(Routine.Wait.OVERLAP))
            assertEquals("等待 Bot 名额", routineWaitTitle(Routine.Wait.BOT_SLOTS))
            assertEquals("等待 Bot 每日额度重置", routineWaitTitle(Routine.Wait.BOT_DAILY))
            assertEquals(
                "92% 已用 · 09:00 额度恢复后补跑一次。",
                routineWaitNote(Routine.Wait.PLAN_LIMIT, Routine.Pause("codex", "five_hour", 92.0, resetAt), zhClock),
            )
            assertEquals(
                "92% 已用 · 额度恢复后补跑一次。",
                routineWaitNote(Routine.Wait.PLAN_LIMIT, Routine.Pause("codex", "five_hour", 92.0, null), zhClock),
            )
            assertEquals(
                "09:00 额度恢复后补跑一次。",
                routineWaitNote(Routine.Wait.PLAN_LIMIT, Routine.Pause("codex", "five_hour", null, resetAt), zhClock),
            )
            assertEquals(
                "额度恢复后补跑一次。",
                routineWaitNote(Routine.Wait.PLAN_LIMIT, null, zhClock),
            )
            assertEquals("上次运行结束后补跑一次。", routineWaitNote(Routine.Wait.OVERLAP, null, zhClock))
            assertEquals("它的 Bot 有空闲名额后补跑一次。", routineWaitNote(Routine.Wait.BOT_SLOTS, null, zhClock))
            assertEquals("它的 Bot 每日上限重新计算后补跑一次。", routineWaitNote(Routine.Wait.BOT_DAILY, null, zhClock))
        } finally {
            YuyuStrings.currentLocale = savedLocale
        }
    }

    @Test
    fun botRoutineSettingsFollowsBotVsOwnRunnerAndSendsEffectiveOptions() {
        val modelOpt = ConfigOption(
            id = "model",
            name = "Model",
            category = ConfigOption.Category.MODEL,
            type = "select",
            value = ConfigValue.Text("gpt-6.3"),
            choices = listOf(
                ConfigOption.Choice("gpt-6.3", "GPT-6.3"),
                ConfigOption.Choice("gpt-6.3-mini", "GPT-6.3 Mini"),
            ),
        )
        val fullEffort = ConfigOption(
            id = "reasoning_effort",
            name = "Effort",
            category = ConfigOption.Category.THOUGHT_LEVEL,
            type = "select",
            value = ConfigValue.Text("medium"),
            choices = listOf(
                ConfigOption.Choice("low", "Low"),
                ConfigOption.Choice("medium", "Medium"),
                ConfigOption.Choice("high", "High"),
            ),
        )
        val miniEffort = ConfigOption(
            id = "reasoning_effort",
            name = "Effort",
            category = ConfigOption.Category.THOUGHT_LEVEL,
            type = "select",
            value = ConfigValue.Text("low"),
            choices = listOf(
                ConfigOption.Choice("low", "Low"),
                ConfigOption.Choice("medium", "Medium"),
            ),
        )
        val codexOptions = AgentOptions(
            agentId = "codex",
            config = listOf(modelOpt, fullEffort),
            levels = mapOf("gpt-6.3-mini" to miniEffort),
        )
        val bot = BotView(id = "bot-1", name = "Helper", agentId = "codex", model = "gpt-6.3", effort = "high")
        val state = HostUiState(id = "h1", name = "Studio", bots = listOf(bot), agentOptions = listOf(codexOptions))
        val base = Routine(
            id = "rt-1",
            name = "Check",
            prompt = "Run",
            agentId = "codex",
            botId = "bot-1",
            trigger = RoutineTrigger(schedule = Schedule.STANDARD),
        )

        // Following its Bot (inheritBotAgent=true or same agent with no explicit model/effort) keeps two rows.
        assertFalse(resolveRoutineRunner(state, base.copy(inheritBotAgent = true)).ownRunner)
        assertFalse(resolveRoutineRunner(state, base).ownRunner)

        // When the Bot has not loaded yet, keep the existing two-row layout.
        val ownEffort = base.copy(
            options = listOf(
                RoutineOption("web_search", ConfigValue.Bool(true)),
                RoutineOption("reasoning_effort", ConfigValue.Text("low")),
            ),
        )
        assertFalse(resolveRoutineRunner(state.copy(bots = emptyList()), ownEffort).ownRunner)

        // Own effort on the Bot's agent shows three rows, fills in Bot's model, and edits the full options.
        val runner = resolveRoutineRunner(state, ownEffort)
        assertTrue(runner.ownRunner)
        val model = ModelOptions(state, runner.routine)
        assertEquals("gpt-6.3", model.model)
        assertEquals("low", model.thought)
        assertEquals("GPT-6.3 · Low", model.label)

        val effortEdit = model.select("high", reasoning = true)
        assertEquals(
            mapOf(
                "web_search" to ConfigValue.Bool(true),
                "model" to ConfigValue.Text("gpt-6.3"),
                "reasoning_effort" to ConfigValue.Text("high"),
            ),
            effortEdit.options.associate { it.id to it.value },
        )
        assertEquals(setOf("options"), effortEdit.toJsonFields().keys)

        // Switching to a model that does not support the filled-in Bot effort drops that effort.
        val ownSameModel = base.copy(
            options = listOf(
                RoutineOption("web_search", ConfigValue.Bool(true)),
                RoutineOption("model", ConfigValue.Text("gpt-6.3")),
            ),
        )
        val sameModelRunner = resolveRoutineRunner(state, ownSameModel)
        assertTrue(sameModelRunner.ownRunner)
        val modelEdit = ModelOptions(state, sameModelRunner.routine).select("gpt-6.3-mini", reasoning = false)
        assertEquals(
            mapOf(
                "web_search" to ConfigValue.Bool(true),
                "model" to ConfigValue.Text("gpt-6.3-mini"),
            ),
            modelEdit.options.associate { it.id to it.value },
        )
        assertEquals(setOf("options"), modelEdit.toJsonFields().keys)
    }
}
