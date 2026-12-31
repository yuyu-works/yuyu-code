package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson

class RoutineDuplicateDraftTest {

    @Test
    fun `duplicates Bot routine with timezone, folders, and settings while stripping full access`() {
        val maxLengthName = "a".repeat(Routine.MAX_NAME_CHARS)
        val raw = """
            {
              "id": "r-0123456789ab",
              "name": "$maxLengthName",
              "prompt": "Check status",
              "agentId": "claude-code",
              "projectPath": "/repo",
              "readRoots": ["/docs", "/notes"],
              "botId": "bot-1",
              "inheritBotAgent": true,
              "botFullAccess": true,
              "permissionMode": "auto",
              "allowSubsessions": true,
              "reportPolicy": "on_error",
              "options": [{"id": "model", "value": "opus"}],
              "trigger": {
                "kind": "schedule",
                "schedule": {"kind": "weekly", "days": [1, 3, 5], "time": "09:30", "timeZone": "Asia/Tokyo"}
              },
              "scope": {"level": "commands", "web": true},
              "timeLimitMinutes": 120,
              "keptRunSessions": 25,
              "enabled": true,
              "state": "on"
            }
        """.trimIndent()

        val source = YuyuJson.decodeFromString<Routine>(raw)
        val draft = source.duplicateDraft { "$it (copy)" }
        val submitted = RoutineDraft.resolveForNewRoutineSubmit(
            stagedDraft = draft,
            stagedHostId = "h1",
            targetHostId = "h1",
            name = draft.name,
            prompt = draft.prompt,
            agentId = draft.agentId,
            projectPath = draft.projectPath,
            options = draft.options,
            schedule = draft.schedule,
            scope = draft.scope,
            timeLimitMinutes = draft.timeLimitMinutes,
        )
        val json = submitted.toJson()

        assertNull(json["enabled"])
        assertEquals("bot-1", json["botId"]?.jsonPrimitive?.content)
        assertEquals(true, json["inheritBotAgent"]?.jsonPrimitive?.booleanOrNull)
        assertEquals(JsonArray(listOf(JsonPrimitive("/docs"), JsonPrimitive("/notes"))), json["readRoots"])
        assertEquals("auto", json["permissionMode"]?.jsonPrimitive?.content)
        assertEquals(true, json["allowSubsessions"]?.jsonPrimitive?.booleanOrNull)
        assertEquals("on_error", json["reportPolicy"]?.jsonPrimitive?.content)
        assertEquals(25, json["keptRunSessions"]?.jsonPrimitive?.intOrNull)
        assertNull(json["botFullAccess"])
        assertEquals(
            "Asia/Tokyo",
            json["trigger"]?.jsonObject?.get("schedule")?.jsonObject?.get("timeZone")?.jsonPrimitive?.content,
        )
        assertTrue(submitted.name.endsWith("(copy)"))
        assertEquals(Routine.MAX_NAME_CHARS, submitted.name.length)

        // Switching host drops host-bound botId, inheritBotAgent, reportPolicy, and readRoots.
        val crossHost = RoutineDraft.resolveForNewRoutineSubmit(
            stagedDraft = draft,
            stagedHostId = "h1",
            targetHostId = "h2",
            name = draft.name,
            prompt = draft.prompt,
            agentId = draft.agentId,
            projectPath = null,
            options = emptyList(),
            schedule = draft.schedule,
            scope = draft.scope,
            timeLimitMinutes = draft.timeLimitMinutes,
        ).toJson()
        assertNull(crossHost["botId"])
        assertNull(crossHost["inheritBotAgent"])
        assertNull(crossHost["reportPolicy"])
        assertNull(crossHost["readRoots"])
        assertNull(crossHost["enabled"])
    }

    @Test
    fun `strips standalone full-access and strictly narrows held routines`() {
        val standaloneFull = YuyuJson.decodeFromString<Routine>(
            """
            {
              "id": "r-111111111111",
              "name": "Full",
              "prompt": "Run",
              "agentId": "claude-code",
              "permissionMode": "full-access",
              "trigger": {"kind": "schedule", "schedule": {"kind": "weekly", "days": [1], "time": "09:00"}},
              "scope": {"level": "commands", "web": true}
            }
            """.trimIndent(),
        )
        val fullJson = standaloneFull.duplicateDraft { "$it (copy)" }.toJson()
        assertNull(fullJson["permissionMode"])
        assertNull(fullJson["botFullAccess"])

        val unknownPreset = YuyuJson.decodeFromString<Routine>(
            """
            {
              "id": "r-111111111112",
              "name": "Future",
              "prompt": "Run",
              "agentId": "claude-code",
              "permissionMode": "future-preset",
              "trigger": {"kind": "schedule", "schedule": {"kind": "weekly", "days": [1], "time": "09:00"}},
              "scope": {"level": "commands", "web": true}
            }
            """.trimIndent(),
        )
        assertEquals("ask", unknownPreset.duplicateDraft { "$it (copy)" }.toJson()["permissionMode"]?.jsonPrimitive?.content)

        val heldOutside = YuyuJson.decodeFromString<Routine>(
            """
            {
              "id": "r-222222222222",
              "name": "Outside",
              "prompt": "Run",
              "agentId": "claude-code",
              "botId": "bot-1",
              "botFullAccess": true,
              "permissionMode": "auto",
              "allowSubsessions": true,
              "hold": {"outside": true, "level": "read"},
              "trigger": {"kind": "schedule", "schedule": {"kind": "weekly", "days": [1], "time": "09:00"}},
              "scope": {"level": "commands", "web": true}
            }
            """.trimIndent(),
        )
        val outsideJson = heldOutside.duplicateDraft { "$it (copy)" }.toJson()
        assertEquals("read", outsideJson["scope"]?.jsonObject?.get("level")?.jsonPrimitive?.content)
        assertEquals(false, outsideJson["scope"]?.jsonObject?.get("web")?.jsonPrimitive?.booleanOrNull)
        assertEquals("ask", outsideJson["permissionMode"]?.jsonPrimitive?.content)
        assertNull(outsideJson["allowSubsessions"])
        assertNull(outsideJson["botFullAccess"])

        val heldWrite = YuyuJson.decodeFromString<Routine>(
            """
            {
              "id": "r-333333333333",
              "name": "WriteHold",
              "prompt": "Run",
              "agentId": "claude-code",
              "permissionMode": "auto",
              "allowSubsessions": true,
              "hold": {"outside": false, "level": "write"},
              "trigger": {"kind": "schedule", "schedule": {"kind": "weekly", "days": [1], "time": "09:00"}},
              "scope": {"level": "commands", "web": true}
            }
            """.trimIndent(),
        )
        val writeJson = heldWrite.duplicateDraft { "$it (copy)" }.toJson()
        assertEquals("edit", writeJson["scope"]?.jsonObject?.get("level")?.jsonPrimitive?.content)
        assertEquals(true, writeJson["scope"]?.jsonObject?.get("web")?.jsonPrimitive?.booleanOrNull)
        assertEquals("accept-edits", writeJson["permissionMode"]?.jsonPrimitive?.content)
        assertNull(writeJson["allowSubsessions"])

        val heldUnread = YuyuJson.decodeFromString<Routine>(
            """
            {
              "id": "r-444444444444",
              "name": "FutureHold",
              "prompt": "Run",
              "agentId": "claude-code",
              "readRoots": ["/docs"],
              "permissionMode": "auto",
              "allowSubsessions": true,
              "hold": {"outside": false, "level": "future-tier"},
              "trigger": {"kind": "schedule", "schedule": {"kind": "weekly", "days": [1], "time": "09:00"}},
              "scope": {"level": "commands", "web": true}
            }
            """.trimIndent(),
        )
        val unreadJson = heldUnread.duplicateDraft { "$it (copy)" }.toJson()
        assertEquals("read", unreadJson["scope"]?.jsonObject?.get("level")?.jsonPrimitive?.content)
        assertEquals(false, unreadJson["scope"]?.jsonObject?.get("web")?.jsonPrimitive?.booleanOrNull)
        assertEquals("ask", unreadJson["permissionMode"]?.jsonPrimitive?.content)
        assertNull(unreadJson["allowSubsessions"])
        assertNull(unreadJson["readRoots"])
    }

    @Test
    fun `clamps max-length names keeping suffix and keeps ordinary drafts unchanged`() {
        val maxName = Routine.duplicateName("x".repeat(Routine.MAX_NAME_CHARS)) { "$it (副本)" }
        assertEquals(Routine.MAX_NAME_CHARS, maxName.length)
        assertTrue(maxName.endsWith("(副本)"))

        val emojiName = Routine.duplicateName("\uD83D\uDE80".repeat(65)) { "$it (copy)" }
        assertTrue(emojiName.length <= Routine.MAX_NAME_CHARS)
        assertTrue(emojiName.endsWith(" (copy)"))
        val emojiPrefix = emojiName.removeSuffix(" (copy)")
        assertTrue(emojiPrefix.isNotEmpty())
        assertFalse(Character.isHighSurrogate(emojiPrefix[emojiPrefix.length - 1]))
        var idx = 0
        while (idx < emojiName.length) {
            val ch = emojiName[idx]
            if (Character.isHighSurrogate(ch)) {
                assertTrue(idx + 1 < emojiName.length && Character.isLowSurrogate(emojiName[idx + 1]))
                idx += 2
            } else {
                assertFalse(Character.isLowSurrogate(ch))
                idx += 1
            }
        }

        val plain = YuyuJson.decodeFromString<Routine>(
            """
            {
              "id": "r-555555555555",
              "name": "Plain",
              "prompt": "Check",
              "agentId": "claude-code",
              "inheritBotAgent": true,
              "trigger": {"kind": "schedule", "schedule": {"kind": "weekly", "days": [1], "time": "09:00"}},
              "scope": {"level": "read", "web": false}
            }
            """.trimIndent(),
        )
        val plainJson = plain.duplicateDraft { "$it (copy)" }.toJson()
        assertEquals("Plain (copy)", plainJson["name"]?.jsonPrimitive?.content)
        assertNull(plainJson["enabled"])
        assertNull(plainJson["botId"])
        assertNull(plainJson["inheritBotAgent"])
        assertNull(plainJson["readRoots"])
        assertNull(plainJson["permissionMode"])
        assertNull(plainJson["allowSubsessions"])
        assertNull(plainJson["reportPolicy"])
        assertNull(plainJson["botFullAccess"])
        assertNull(RoutineDraft(name = "Fresh", prompt = "Hi").toJson()["enabled"])
    }

    @Test
    fun `standalonePermissionMode ignores Bot routines and RoutineChange Scope clears permissionMode only when requested`() {
        val standalone = YuyuJson.decodeFromString<Routine>(
            """
            {
              "id": "r-666666666666",
              "name": "Full",
              "prompt": "Run",
              "agentId": "claude-code",
              "permissionMode": "full-access",
              "trigger": {"kind": "schedule", "schedule": {"kind": "weekly", "days": [1], "time": "09:00"}},
              "scope": {"level": "commands", "web": false}
            }
            """.trimIndent(),
        )
        assertEquals("full-access", standalone.standalonePermissionMode)
        assertTrue(standalone.hasStandaloneFullAccess)
        assertNull(standalone.copy(botId = "bot-1").standalonePermissionMode)
        assertFalse(standalone.copy(botId = "bot-1").hasStandaloneFullAccess)
        assertNull(standalone.copy(permissionMode = "   ").standalonePermissionMode)
        assertNull(standalone.copy(permissionMode = null).standalonePermissionMode)

        val cleared = RoutineChange.Scope(standalone.scope, clearPermissionMode = true).toJsonFields()
        assertEquals(JsonNull, cleared["permissionMode"])
        assertFalse("botFullAccess" in cleared)

        val untouched = RoutineChange.Scope(standalone.scope).toJsonFields()
        assertEquals(setOf("scope"), untouched.keys)
        assertFalse("permissionMode" in untouched)
    }

    @Test
    fun `copying a Bot-following routine resolves the Bot current runner and detaches on edits`() {
        val claudeOptions = AgentOptions(
            agentId = "claude-code",
            config = listOf(
                ConfigOption(
                    id = "model",
                    name = "Model",
                    category = ConfigOption.Category.MODEL,
                    type = "select",
                    value = ConfigValue.Text("claude-sonnet-4-6"),
                ),
                ConfigOption(
                    id = "effort",
                    name = "Effort",
                    category = ConfigOption.Category.THOUGHT_LEVEL,
                    type = "select",
                    value = ConfigValue.Text("medium"),
                ),
            ),
        )
        val bot = BotView(
            id = "bot-1",
            name = "Ops",
            handle = "ops",
            agentId = "claude-code",
            model = "claude-sonnet-4-6",
            effort = "high",
        )
        val followingRoutine = Routine(
            id = "r-follow",
            name = "Daily",
            prompt = "Check status",
            agentId = "codex",
            botId = "bot-1",
            inheritBotAgent = true,
            options = listOf(RoutineOption("model", ConfigValue.Text("gpt-5"))),
            trigger = RoutineTrigger(schedule = Schedule.STANDARD),
        )
        val stagedFollowing = followingRoutine.duplicateDraft { "$it (copy)" }

        // 1. Following Bot: resolves Claude Code + Bot's model/effort, and keeps inheritBotAgent on direct submit.
        val resolved = RoutineDraft.resolveCopyBotRunner(
            stagedDraft = stagedFollowing,
            stagedHostId = "h1",
            targetHostId = "h1",
            agentChanged = false,
            bot = bot,
            agentOptions = listOf(claudeOptions),
        )
        assertTrue(resolved.followingBot)
        assertTrue(resolved.botLoaded)
        assertEquals("claude-code", resolved.agentId)
        assertEquals(
            listOf(
                RoutineOption("model", ConfigValue.Text("claude-sonnet-4-6")),
                RoutineOption("effort", ConfigValue.Text("high")),
            ),
            resolved.options,
        )
        val directSubmit = RoutineDraft.resolveForNewRoutineSubmit(
            stagedDraft = stagedFollowing,
            stagedHostId = "h1",
            targetHostId = "h1",
            name = "Daily renamed",
            prompt = stagedFollowing.prompt,
            agentId = resolved.agentId!!,
            projectPath = stagedFollowing.projectPath,
            options = resolved.options,
            schedule = stagedFollowing.schedule,
            scope = stagedFollowing.scope,
            timeLimitMinutes = stagedFollowing.timeLimitMinutes,
            agentChanged = false,
        )
        assertEquals(true, directSubmit.inheritBotAgent)
        assertEquals("bot-1", directSubmit.botId)
        assertEquals("claude-code", directSubmit.agentId)
        assertEquals(resolved.options, directSubmit.options)

        // 2. Changing only model detaches from Bot and submits Claude Code with the new model.
        val modelPickedRunner = RoutineDraft.resolveCopyBotRunner(
            stagedDraft = stagedFollowing,
            stagedHostId = "h1",
            targetHostId = "h1",
            agentChanged = true,
            bot = bot,
            agentOptions = listOf(claudeOptions),
        )
        assertFalse(modelPickedRunner.followingBot)
        val newModelOpts = listOf(RoutineOption("model", ConfigValue.Text("claude-opus-4-6")))
        val modelOnlySubmit = RoutineDraft.resolveForNewRoutineSubmit(
            stagedDraft = stagedFollowing,
            stagedHostId = "h1",
            targetHostId = "h1",
            name = stagedFollowing.name,
            prompt = stagedFollowing.prompt,
            agentId = resolved.agentId!!,
            projectPath = stagedFollowing.projectPath,
            options = newModelOpts,
            schedule = stagedFollowing.schedule,
            scope = stagedFollowing.scope,
            timeLimitMinutes = stagedFollowing.timeLimitMinutes,
            agentChanged = true,
        )
        assertNull(modelOnlySubmit.inheritBotAgent)
        assertEquals("bot-1", modelOnlySubmit.botId)
        assertEquals("claude-code", modelOnlySubmit.agentId)
        assertEquals(newModelOpts, modelOnlySubmit.options)

        // 3. Manually switching back to Codex detaches from Bot and submits Codex.
        val manualCodexSubmit = RoutineDraft.resolveForNewRoutineSubmit(
            stagedDraft = stagedFollowing,
            stagedHostId = "h1",
            targetHostId = "h1",
            name = stagedFollowing.name,
            prompt = stagedFollowing.prompt,
            agentId = "codex",
            projectPath = stagedFollowing.projectPath,
            options = emptyList(),
            schedule = stagedFollowing.schedule,
            scope = stagedFollowing.scope,
            timeLimitMinutes = stagedFollowing.timeLimitMinutes,
            agentChanged = true,
        )
        assertNull(manualCodexSubmit.inheritBotAgent)
        assertEquals("bot-1", manualCodexSubmit.botId)
        assertEquals("codex", manualCodexSubmit.agentId)
        assertEquals(emptyList<RoutineOption>(), manualCodexSubmit.options)

        // 4. Bot routine with its own agent (inheritBotAgent = false) stays on its own agent/options.
        val ownAgentDraft = followingRoutine.copy(inheritBotAgent = false).duplicateDraft { "$it (copy)" }
        val ownRunner = RoutineDraft.resolveCopyBotRunner(
            stagedDraft = ownAgentDraft,
            stagedHostId = "h1",
            targetHostId = "h1",
            agentChanged = false,
            bot = bot,
            agentOptions = listOf(claudeOptions),
        )
        assertFalse(ownRunner.followingBot)
        assertFalse(ownRunner.botLoaded)
        assertNull(ownRunner.agentId)
        val ownSubmit = RoutineDraft.resolveForNewRoutineSubmit(
            stagedDraft = ownAgentDraft,
            stagedHostId = "h1",
            targetHostId = "h1",
            name = ownAgentDraft.name,
            prompt = ownAgentDraft.prompt,
            agentId = ownAgentDraft.agentId,
            projectPath = ownAgentDraft.projectPath,
            options = ownAgentDraft.options,
            schedule = ownAgentDraft.schedule,
            scope = ownAgentDraft.scope,
            timeLimitMinutes = ownAgentDraft.timeLimitMinutes,
            agentChanged = false,
        )
        assertNull(ownSubmit.inheritBotAgent)
        assertEquals("bot-1", ownSubmit.botId)
        assertEquals("codex", ownSubmit.agentId)
        assertEquals(ownAgentDraft.options, ownSubmit.options)

        // 5. Routine without a Bot stays unchanged.
        val standaloneDraft = followingRoutine.copy(botId = null, inheritBotAgent = null).duplicateDraft { "$it (copy)" }
        val standaloneRunner = RoutineDraft.resolveCopyBotRunner(
            stagedDraft = standaloneDraft,
            stagedHostId = "h1",
            targetHostId = "h1",
            agentChanged = false,
            bot = bot,
            agentOptions = listOf(claudeOptions),
        )
        assertFalse(standaloneRunner.followingBot)
        assertNull(standaloneRunner.agentId)

        // 6. Bot not loaded yet: marks followingBot=true & botLoaded=false so stale Codex is hidden,
        // while direct submit still keeps inheritBotAgent=true; switching hosts drops followingBot.
        val unloadedRunner = RoutineDraft.resolveCopyBotRunner(
            stagedDraft = stagedFollowing,
            stagedHostId = "h1",
            targetHostId = "h1",
            agentChanged = false,
            bot = null,
            agentOptions = listOf(claudeOptions),
        )
        assertTrue(unloadedRunner.followingBot)
        assertFalse(unloadedRunner.botLoaded)
        assertNull(unloadedRunner.agentId)
        val unloadedSubmit = RoutineDraft.resolveForNewRoutineSubmit(
            stagedDraft = stagedFollowing,
            stagedHostId = "h1",
            targetHostId = "h1",
            name = stagedFollowing.name,
            prompt = stagedFollowing.prompt,
            agentId = stagedFollowing.agentId,
            projectPath = stagedFollowing.projectPath,
            options = stagedFollowing.options,
            schedule = stagedFollowing.schedule,
            scope = stagedFollowing.scope,
            timeLimitMinutes = stagedFollowing.timeLimitMinutes,
            agentChanged = false,
        )
        assertEquals(true, unloadedSubmit.inheritBotAgent)
        assertEquals("bot-1", unloadedSubmit.botId)

        val otherHostRunner = RoutineDraft.resolveCopyBotRunner(
            stagedDraft = stagedFollowing,
            stagedHostId = "h1",
            targetHostId = "h2",
            agentChanged = false,
            bot = bot,
            agentOptions = listOf(claudeOptions),
        )
        assertFalse(otherHostRunner.followingBot)
        assertFalse(otherHostRunner.botLoaded)
        assertNull(otherHostRunner.agentId)
    }
}
