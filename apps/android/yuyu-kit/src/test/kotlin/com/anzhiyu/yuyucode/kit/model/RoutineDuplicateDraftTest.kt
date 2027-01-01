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

    private val followDraft = Routine(
        id = "r-follow",
        name = "Daily",
        prompt = "Check status",
        agentId = "codex",
        botId = "bot-1",
        inheritBotAgent = true,
        options = listOf(RoutineOption("model", ConfigValue.Text("gpt-5"))),
        trigger = RoutineTrigger(schedule = Schedule.STANDARD),
    ).duplicateDraft { "$it (copy)" }

    @Test
    fun `copyFollowsBot requires a Bot, inheritance, the original host and no manual pick`() {
        assertTrue(RoutineDraft.copyFollowsBot(followDraft, "h1", "h1", false))
        assertFalse(RoutineDraft.copyFollowsBot(followDraft.copy(botId = null), "h1", "h1", false))
        assertFalse(RoutineDraft.copyFollowsBot(followDraft.copy(botId = " "), "h1", "h1", false))
        assertFalse(RoutineDraft.copyFollowsBot(followDraft.copy(inheritBotAgent = false), "h1", "h1", false))
        assertFalse(RoutineDraft.copyFollowsBot(followDraft, "h1", "h2", false))
        assertFalse(RoutineDraft.copyFollowsBot(followDraft, null, null, false))
        assertFalse(RoutineDraft.copyFollowsBot(followDraft, "h1", "h1", true))
        assertFalse(RoutineDraft.copyFollowsBot(null, "h1", "h1", false))
    }

    private fun submitCopy(
        draft: RoutineDraft,
        selection: RoutineAgentSelection = RoutineAgentSelection(draft.agentId, draft.options),
        botGone: Boolean = false,
    ) = RoutineDraft.resolveForNewRoutineSubmit(
        stagedDraft = draft,
        stagedHostId = "h1",
        targetHostId = "h1",
        name = "Daily renamed",
        prompt = draft.prompt,
        agentId = selection.agentId,
        projectPath = draft.projectPath,
        options = selection.options,
        schedule = draft.schedule,
        scope = draft.scope,
        timeLimitMinutes = draft.timeLimitMinutes,
        agentChanged = selection.agentChanged,
        botGone = botGone,
    )

    @Test
    fun deletedBotCopyUsesFormAgentAndKeepsReadRoots() {
        val draft = followDraft.copy(readRoots = listOf("/docs"), reportPolicy = "on_error")
        assertFalse(RoutineDraft.copyFollowsBot(draft, "h1", "h1", false, botGone = true))
        val unchanged = submitCopy(draft, botGone = false).toJson()
        assertEquals("bot-1", unchanged["botId"]?.jsonPrimitive?.content)
        assertEquals(true, unchanged["inheritBotAgent"]?.jsonPrimitive?.booleanOrNull)
        assertEquals("on_error", unchanged["reportPolicy"]?.jsonPrimitive?.content)

        val initial = RoutineAgentSelection(draft.agentId, draft.options)
        for (selection in listOf(initial, initial.onPickerResult("claude-code", followingBot = false))) {
            val json = submitCopy(draft, selection, botGone = true).toJson()
            assertEquals(selection.agentId, json["agentId"]?.jsonPrimitive?.content)
            assertEquals(JsonArray(listOf(JsonPrimitive("/docs"))), json["readRoots"])
            assertNull(json["botId"])
            assertNull(json["inheritBotAgent"])
            assertNull(json["reportPolicy"])
        }
    }

    @Test
    fun `renaming a copy keeps inheritance without loading the Bot`() {
        val json = submitCopy(followDraft).toJson()
        assertEquals("Daily renamed", json["name"]?.jsonPrimitive?.content)
        assertEquals("bot-1", json["botId"]?.jsonPrimitive?.content)
        assertEquals(true, json["inheritBotAgent"]?.jsonPrimitive?.booleanOrNull)
    }

    private val agents = listOf(
        AgentStatus(id = "codex", name = "Codex", state = "ready"),
        AgentStatus(id = "claude-code", name = "Claude Code", state = "ready"),
    )

    private fun follows(selection: RoutineAgentSelection, host: String) =
        RoutineDraft.copyFollowsBot(followDraft, "h1", host, selection.agentChanged)

    private fun returnFromOtherHost(picked: String?): RoutineAgentSelection {
        val initial = RoutineAgentSelection(followDraft.agentId, followDraft.options)
        assertTrue(follows(initial, "h1"))
        val onOtherHost = follows(initial, "h2")
        assertFalse(onOtherHost)
        assertEquals("Codex", initial.visibleAgentName(agents, onOtherHost))
        return initial.onPickerResult(picked, onOtherHost)
    }

    @Test
    fun `reselecting checked Codex on another host keeps Codex back on the original host`() {
        val selection = returnFromOtherHost("codex")
        assertEquals("Codex", selection.visibleAgentName(agents, follows(selection, "h1")))
        val json = submitCopy(followDraft, selection).toJson()
        assertEquals("bot-1", json["botId"]?.jsonPrimitive?.content)
        assertFalse("inheritBotAgent" in json)
        assertEquals("codex", json["agentId"]?.jsonPrimitive?.content)
    }

    @Test
    fun `dismissing the picker on another host resumes following on return`() {
        val selection = returnFromOtherHost(null)
        assertTrue(follows(selection, "h1"))
        assertNull(selection.visibleAgentName(agents, follows(selection, "h1")))
        val json = submitCopy(followDraft, selection).toJson()
        assertEquals("bot-1", json["botId"]?.jsonPrimitive?.content)
        assertEquals(true, json["inheritBotAgent"]?.jsonPrimitive?.booleanOrNull)
    }

    @Test
    fun `picking the stored agent while following stops inheritance and resets options`() {
        val initial = RoutineAgentSelection(followDraft.agentId, followDraft.options)
        val selection = initial.onPickerResult("codex", follows(initial, "h1"))
        assertEquals("Codex", selection.visibleAgentName(agents, follows(selection, "h1")))
        val codex = submitCopy(followDraft, selection)
        assertEquals("bot-1", codex.botId)
        assertFalse("inheritBotAgent" in codex.toJson())
        assertEquals("codex", codex.agentId)
        assertTrue(codex.options.isEmpty())
    }

    @Test
    fun `reselecting the same agent on a standalone routine preserves its model`() {
        val draft = followDraft.copy(botId = null, inheritBotAgent = null)
        val initial = RoutineAgentSelection(draft.agentId, draft.options)
        val following = RoutineDraft.copyFollowsBot(draft, "h1", "h1", initial.agentChanged)
        val selection = initial.onPickerResult("codex", following)
        val submitted = submitCopy(draft, selection)
        assertEquals("codex", submitted.agentId)
        assertEquals(listOf(RoutineOption("model", ConfigValue.Text("gpt-5"))), submitted.options)
    }

    @Test
    fun `picking another agent and model keeps the Bot but drops inheritance`() {
        val initial = RoutineAgentSelection(followDraft.agentId, followDraft.options)
        val picked = initial.onPickerResult("claude-code", follows(initial, "h1"))
        assertTrue(picked.options.isEmpty())
        val opus = listOf(RoutineOption("model", ConfigValue.Text("claude-opus-4-6")))
        val claude = submitCopy(followDraft, picked.copy(options = opus))
        assertEquals("bot-1", claude.botId)
        assertNull(claude.toJson()["inheritBotAgent"])
        assertEquals("claude-code", claude.agentId)
        assertEquals(opus, claude.options)
    }

    @Test
    fun `copies with a fixed agent keep their settings with or without a Bot`() {
        for (botId in listOf("bot-1", null)) {
            val draft = followDraft.copy(botId = botId, inheritBotAgent = null)
            assertFalse(RoutineDraft.copyFollowsBot(draft, "h1", "h1", false))
            val submitted = submitCopy(draft)
            assertEquals(botId, submitted.botId)
            assertNull(submitted.toJson()["inheritBotAgent"])
            assertEquals("codex", submitted.agentId)
            assertEquals(draft.options, submitted.options)
        }
    }
}
