package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson

class AutoCompactProtocolTest {

    @Test
    fun `IdleSessions decodes legacy payloads without compact fields and modern payloads with compact fields`() {
        val legacy = ModelJson.decodeFromJsonElement<HostSettings>(
            YuyuJson.parseToJsonElement(
                """
                {
                  "idleSessions": {
                    "release": "auto",
                    "outOfView": 15,
                    "inView": 30,
                    "limit": 3
                  }
                }
                """.trimIndent(),
            ),
        )
        val legacyIdle = legacy.idleSessions
        assertNotNull(legacyIdle)
        assertEquals("auto", legacyIdle!!.release)
        assertEquals(15, legacyIdle.outOfView)
        assertEquals(30, legacyIdle.inView)
        assertEquals(3, legacyIdle.limit)
        assertNull(legacyIdle.compact)
        assertNull(legacyIdle.compactBotMain)
        assertNull(legacyIdle.compactMinPercent)
        assertNull(legacyIdle.compactLeadMinutes)
        assertNull(legacyIdle.compactShortCache)

        val modern = ModelJson.decodeFromJsonElement<HostSettings>(
            YuyuJson.parseToJsonElement(
                """
                {
                  "idleSessions": {
                    "release": "custom",
                    "outOfView": 5,
                    "inView": 15,
                    "limit": null,
                    "compact": true,
                    "compactBotMain": true,
                    "compactMinPercent": 60,
                    "compactLeadMinutes": 10,
                    "compactShortCache": true
                  }
                }
                """.trimIndent(),
            ),
        )
        val modernIdle = modern.idleSessions
        assertNotNull(modernIdle)
        assertEquals(true, modernIdle!!.compact)
        assertEquals(true, modernIdle.compactBotMain)
        assertEquals(60, modernIdle.compactMinPercent)
        assertEquals(10, modernIdle.compactLeadMinutes)
        assertEquals(true, modernIdle.compactShortCache)

        // Explicit false stays false (switch visible and off); non-boolean values decode as null (never defaulted).
        val botMainFalse = ModelJson.decodeFromJsonElement<HostSettings>(
            YuyuJson.parseToJsonElement(
                """
                {
                  "idleSessions": {
                    "release": "auto",
                    "outOfView": 15,
                    "inView": 30,
                    "compact": false,
                    "compactBotMain": false
                  }
                }
                """.trimIndent(),
            ),
        )
        assertEquals(false, botMainFalse.idleSessions?.compactBotMain)

        for (bad in listOf("null", """"true"""", "1", "{}")) {
            val decoded = ModelJson.decodeFromJsonElement<HostSettings>(
                YuyuJson.parseToJsonElement(
                    """
                    {
                      "idleSessions": {
                        "release": "auto",
                        "outOfView": 15,
                        "inView": 30,
                        "compactBotMain": $bad
                      }
                    }
                    """.trimIndent(),
                ),
            )
            assertNull(decoded.idleSessions?.compactBotMain, bad)
        }

        assertEquals(listOf(30, 40, 50, 60, 70, 80, 90), HostSettings.IdleSessions.compactMinPercents)
        assertEquals(listOf(2, 5, 10, 15), HostSettings.IdleSessions.compactLeadMinutesOptions)
    }

    @Test
    fun `HostSettingsPatch encodes idleSessions compact fields selectively and builds partial patches`() {
        val legacyIdle = HostSettings.IdleSessions(
            release = "auto",
            outOfView = 15,
            inView = 30,
            limit = null,
        )
        val legacyPatchObj = HostSettingsPatch().idleSessions(legacyIdle).json["idleSessions"] as JsonObject
        assertEquals(JsonPrimitive("auto"), legacyPatchObj["release"])
        assertEquals(JsonNull, legacyPatchObj["limit"])
        assertFalse("compact" in legacyPatchObj)
        assertFalse("compactBotMain" in legacyPatchObj)
        assertFalse("compactMinPercent" in legacyPatchObj)
        assertFalse("compactLeadMinutes" in legacyPatchObj)
        assertFalse("compactShortCache" in legacyPatchObj)

        val modernIdle = legacyIdle.copy(
            compact = true,
            compactBotMain = false,
            compactMinPercent = 70,
            compactLeadMinutes = 5,
            compactShortCache = false,
        )
        val modernPatchObj = HostSettingsPatch().idleSessions(modernIdle).json["idleSessions"] as JsonObject
        assertEquals(JsonPrimitive(true), modernPatchObj["compact"])
        assertEquals(JsonPrimitive(false), modernPatchObj["compactBotMain"])
        assertEquals(JsonPrimitive(70), modernPatchObj["compactMinPercent"])
        assertEquals(JsonPrimitive(5), modernPatchObj["compactLeadMinutes"])
        assertEquals(JsonPrimitive(false), modernPatchObj["compactShortCache"])

        val compactOnly = HostSettingsPatch().idleCompact(true)
        val compactObj = compactOnly.json["idleSessions"] as JsonObject
        assertEquals(setOf("compact"), compactObj.keys)
        assertEquals(JsonPrimitive(true), compactObj["compact"])

        val botMainOnly = HostSettingsPatch().idleCompactBotMain(false)
        assertEquals(setOf("idleSessions"), botMainOnly.json.keys)
        val botMainObj = botMainOnly.json["idleSessions"] as JsonObject
        assertEquals(setOf("compactBotMain"), botMainObj.keys)
        assertEquals(JsonPrimitive(false), botMainObj["compactBotMain"])
        assertTrue(RemoteAccessPolicy.isRemoteSettingsPatchAllowedForAndroid(botMainOnly))

        val botMainOnOnly = HostSettingsPatch().idleCompactBotMain(true)
        val botMainOnObj = botMainOnOnly.json["idleSessions"] as JsonObject
        assertEquals(setOf("compactBotMain"), botMainOnObj.keys)
        assertEquals(JsonPrimitive(true), botMainOnObj["compactBotMain"])

        val chained = HostSettingsPatch()
            .idleCompact(true)
            .idleCompactMinPercent(80)
            .idleCompactLeadMinutes(15)
            .idleCompactShortCache(false)
        val chainedObj = chained.json["idleSessions"] as JsonObject
        assertEquals(JsonPrimitive(true), chainedObj["compact"])
        assertEquals(JsonPrimitive(80), chainedObj["compactMinPercent"])
        assertEquals(JsonPrimitive(15), chainedObj["compactLeadMinutes"])
        assertEquals(JsonPrimitive(false), chainedObj["compactShortCache"])
        assertTrue(RemoteAccessPolicy.isRemoteSettingsPatchAllowedForAndroid(chained))
    }

    @Test
    fun `HostSettings Harness autoCompactThreshold decodes false, integer, null, and tolerates unknown inputs`() {
        val settings = ModelJson.decodeFromJsonElement<HostSettings>(
            YuyuJson.parseToJsonElement(
                """
                {
                  "agents": {
                    "antigravity": { "autoCompactThreshold": false },
                    "agy-pct": { "autoCompactThreshold": 80 },
                    "agy-min": { "autoCompactThreshold": 10 },
                    "agy-max": { "autoCompactThreshold": 100 },
                    "agy-whole-double": { "autoCompactThreshold": 85.0 },
                    "agy-null": { "autoCompactThreshold": null },
                    "agy-absent": { "enabled": true },
                    "agy-true": { "autoCompactThreshold": true },
                    "agy-too-low": { "autoCompactThreshold": 9 },
                    "agy-too-high": { "autoCompactThreshold": 101 },
                    "agy-fraction": { "autoCompactThreshold": 80.5 },
                    "agy-string": { "autoCompactThreshold": "80" },
                    "agy-object": { "autoCompactThreshold": { "percent": 80 } }
                  }
                }
                """.trimIndent(),
            ),
        )

        assertEquals(
            HostSettings.Harness.AutoCompactThreshold.Off,
            settings.agents["antigravity"]?.autoCompactThreshold,
        )
        assertEquals(
            HostSettings.Harness.AutoCompactThreshold.Percent(80),
            settings.agents["agy-pct"]?.autoCompactThreshold,
        )
        assertEquals(
            HostSettings.Harness.AutoCompactThreshold.Percent(10),
            settings.agents["agy-min"]?.autoCompactThreshold,
        )
        assertEquals(
            HostSettings.Harness.AutoCompactThreshold.Percent(100),
            settings.agents["agy-max"]?.autoCompactThreshold,
        )
        assertEquals(
            HostSettings.Harness.AutoCompactThreshold.Percent(85),
            settings.agents["agy-whole-double"]?.autoCompactThreshold,
        )
        assertNull(settings.agents["agy-null"]?.autoCompactThreshold)
        assertNull(settings.agents["agy-absent"]?.autoCompactThreshold)
        assertNull(settings.agents["agy-true"]?.autoCompactThreshold)
        assertNull(settings.agents["agy-too-low"]?.autoCompactThreshold)
        assertNull(settings.agents["agy-too-high"]?.autoCompactThreshold)
        assertNull(settings.agents["agy-fraction"]?.autoCompactThreshold)
        assertNull(settings.agents["agy-string"]?.autoCompactThreshold)
        assertNull(settings.agents["agy-object"]?.autoCompactThreshold)
    }

    @Test
    fun `HostSettingsPatch autoCompactThreshold encodes false, integer, and JsonNull and merges agent keys`() {
        val offPatch = HostSettingsPatch().autoCompactThreshold(
            "antigravity",
            HostSettings.Harness.AutoCompactThreshold.Off,
        )
        val offAgent = (offPatch.json["agents"] as JsonObject)["antigravity"] as JsonObject
        assertEquals(JsonPrimitive(false), offAgent["autoCompactThreshold"])

        val pctPatch = HostSettingsPatch().autoCompactThreshold(
            "antigravity",
            HostSettings.Harness.AutoCompactThreshold.Percent(80),
        )
        val pctAgent = (pctPatch.json["agents"] as JsonObject)["antigravity"] as JsonObject
        assertEquals(JsonPrimitive(80), pctAgent["autoCompactThreshold"])

        val resetPatch = HostSettingsPatch().autoCompactThreshold("antigravity", null)
        val resetAgent = (resetPatch.json["agents"] as JsonObject)["antigravity"] as JsonObject
        assertEquals(JsonNull, resetAgent["autoCompactThreshold"])

        val merged = HostSettingsPatch()
            .autoUpdate("antigravity", true)
            .autoCompactThreshold("antigravity", HostSettings.Harness.AutoCompactThreshold.Percent(75))
        val mergedAgent = (merged.json["agents"] as JsonObject)["antigravity"] as JsonObject
        assertEquals(JsonPrimitive(true), mergedAgent["autoUpdate"])
        assertEquals(JsonPrimitive(75), mergedAgent["autoCompactThreshold"])
        assertTrue(RemoteAccessPolicy.isRemoteSettingsPatchAllowedForAndroid(merged))
    }

    @Test
    fun `AutoCompactThreshold host version gate honors dev builds, 0_1_109+, and existing field presence`() {
        assertTrue(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost("0.0.0"))
        assertTrue(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost("0.0.0-dev"))
        assertTrue(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost("0.1.109"))
        assertTrue(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost("v0.1.109"))
        assertTrue(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost("0.1.110"))
        assertTrue(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost("0.2.0"))
        assertFalse(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost("0.1.108"))
        assertFalse(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost("0.1.99"))
        assertFalse(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost(null))
        assertFalse(HostSettings.Harness.AutoCompactThreshold.isSupportedByHost(""))

        // Presence of the field on the host settings always enables editing.
        assertTrue(
            HostSettings.Harness.AutoCompactThreshold.isSupportedByHost(
                hostVersion = "0.1.108",
                currentValue = HostSettings.Harness.AutoCompactThreshold.Off,
            ),
        )
        assertTrue(
            HostSettings.Harness.AutoCompactThreshold.isSupportedByHost(
                hostVersion = null,
                currentValue = HostSettings.Harness.AutoCompactThreshold.Percent(80),
            ),
        )
    }

    @Test
    fun `CompactionEntry decodes trigger values and omitted trigger or summary`() {
        val cases = listOf(
            """{"id":"c1","kind":"compaction","status":"in_progress","trigger":"idle"}""" to
                CompactionEntry(id = "c1", status = "in_progress", summary = "", trigger = "idle"),
            """{"id":"c2","kind":"compaction","status":"completed","summary":"Trimmed","trigger":"threshold"}""" to
                CompactionEntry(id = "c2", status = "completed", summary = "Trimmed", trigger = "threshold"),
            """{"id":"c3","kind":"compaction","status":"completed","summary":"Done","trigger":"user"}""" to
                CompactionEntry(id = "c3", status = "completed", summary = "Done", trigger = "user"),
            """{"id":"c4","kind":"compaction","status":"failed","summary":""}""" to
                CompactionEntry(id = "c4", status = "failed", summary = "", trigger = null),
            """{"id":"c5","kind":"compaction","status":"cancelled","summary":"","trigger":null}""" to
                CompactionEntry(id = "c5", status = "cancelled", summary = "", trigger = null),
        )

        for ((raw, expected) in cases) {
            val decoded = ThreadEntry.fromJson(YuyuJson.parseToJsonElement(raw) as JsonObject)
            assertTrue(decoded is ThreadEntry.Compaction, "Expected Compaction for $raw")
            assertEquals(expected, (decoded as ThreadEntry.Compaction).entry)
        }
    }

    @Test
    fun `HostSettings startModeChoices mirrors host isStartMode and Pi permissionModes gate`() {
        val baseHost = ModelJson.decodeFromJsonElement<HostSettings>(
            YuyuJson.parseToJsonElement("{}"),
        )
        val piEnabledHost = ModelJson.decodeFromJsonElement<HostSettings>(
            YuyuJson.parseToJsonElement(
                """{"agents":{"pi":{"permissionModes":true}}}""",
            ),
        )
        val piDisabledHost = ModelJson.decodeFromJsonElement<HostSettings>(
            YuyuJson.parseToJsonElement(
                """{"agents":{"pi":{"permissionModes":false}}}""",
            ),
        )
        assertNull(baseHost.agents["pi"]?.permissionModes)
        assertEquals(true, piEnabledHost.agents["pi"]?.permissionModes)
        assertEquals(false, piDisabledHost.agents["pi"]?.permissionModes)

        val modeOption = ConfigOption(
            id = "mode",
            name = "Mode",
            category = ConfigOption.Category.MODE,
            type = "select",
            value = ConfigValue.Text("default"),
            choices = listOf(
                ConfigOption.Choice("default", "Ask"),
                ConfigOption.Choice("dontAsk", "Don't ask"),
                ConfigOption.Choice("acceptEdits", "Accept edits"),
                ConfigOption.Choice("auto", "Auto"),
                ConfigOption.Choice("yolo", "Full access"),
                ConfigOption.Choice("other", "Other"),
                ConfigOption.Choice("", "Empty"),
                ConfigOption.Choice("a".repeat(65), "Too long"),
            ),
        )
        fun entry(agentId: String, config: List<ConfigOption> = listOf(modeOption)) =
            AgentOptions(agentId = agentId, config = config, observedAt = 1.0)

        for (id in listOf("qoder", "qoder-cn", "qoder-cn~work")) {
            assertEquals(
                listOf("default", "acceptEdits", "auto", "yolo"),
                baseHost.startModeChoices(entry(id)).map { it.value },
                id,
            )
            assertTrue(baseHost.startModeChoices(entry(id), hostVersion = "0.2.17").isEmpty(), "$id@0.2.17")
            assertEquals(
                listOf("default", "acceptEdits", "auto", "yolo"),
                baseHost.startModeChoices(entry(id), hostVersion = "0.2.18").map { it.value },
                "$id@0.2.18",
            )
            assertEquals(
                listOf("default", "acceptEdits", "auto", "yolo"),
                baseHost.startModeChoices(entry(id), hostVersion = "0.2.19").map { it.value },
                "$id@0.2.19",
            )
        }
        for (id in listOf("claude-code", "codex", "deepseek", "antigravity", "grok", "omp", "codex~work")) {
            assertEquals(
                listOf("default", "dontAsk", "acceptEdits", "auto", "yolo", "other"),
                baseHost.startModeChoices(entry(id)).map { it.value },
                id,
            )
        }
        assertEquals(
            listOf("default", "dontAsk", "acceptEdits", "auto", "yolo", "other"),
            baseHost.startModeChoices(entry("codex"), hostVersion = "0.2.17").map { it.value },
        )
        assertTrue(baseHost.startModeChoices(entry("pi")).isEmpty())
        assertTrue(piDisabledHost.startModeChoices(entry("pi")).isEmpty())
        assertEquals(
            listOf("default", "dontAsk", "acceptEdits", "auto", "yolo", "other"),
            piEnabledHost.startModeChoices(entry("pi")).map { it.value },
        )
        assertEquals(
            listOf("default", "dontAsk", "acceptEdits", "auto", "yolo", "other"),
            piEnabledHost.startModeChoices(entry("pi~work")).map { it.value },
        )
        for (id in listOf("opencode", "droid", "gemini", "doubao", "gitlab-duo")) {
            assertTrue(baseHost.startModeChoices(entry(id)).isEmpty(), id)
        }
        assertTrue(
            baseHost.startModeChoices(
                entry("qoder", listOf(modeOption.copy(category = ConfigOption.Category.MODEL))),
            ).isEmpty(),
        )
        assertTrue(baseHost.startModeChoices(entry("qoder", emptyList())).isEmpty())

        // Malformed permissionModes values (object, string, number) must not break decoding other host settings,
        // and Pi must treat them as disabled.
        for (bad in listOf("{}", """"true"""", "1")) {
            val decoded = ModelJson.decodeFromJsonElement<HostSettings>(
                YuyuJson.parseToJsonElement(
                    """{"general":{"sessionTitles":false},"agents":{"pi":{"permissionModes":$bad},"antigravity":{"autoCompactThreshold":80}}}""",
                ),
            )
            assertFalse(decoded.general.sessionTitles, bad)
            assertEquals(
                HostSettings.Harness.AutoCompactThreshold.Percent(80),
                decoded.agents["antigravity"]?.autoCompactThreshold,
                bad,
            )
            assertNull(decoded.agents["pi"]?.permissionModes, bad)
            assertTrue(decoded.startModeChoices(entry("pi")).isEmpty(), bad)
        }
    }

    @Test
    fun `SessionUsage and ContextBreakdown decode autoCompactWindow and compute effectiveSize and share`() {
        val capped = ModelJson.decodeFromJsonElement<SessionUsage>(
            YuyuJson.parseToJsonElement("""{"used":467000,"size":1000000,"autoCompactWindow":500000}"""),
        )
        assertEquals(500_000, capped.autoCompactWindow)
        assertEquals(500_000, capped.effectiveSize)
        assertEquals(1_000_000, capped.modelSize)
        assertEquals(0.934, capped.share, 0.0001)

        val uncapped = ModelJson.decodeFromJsonElement<SessionUsage>(
            YuyuJson.parseToJsonElement("""{"used":467000,"size":1000000}"""),
        )
        assertNull(uncapped.autoCompactWindow)
        assertEquals(1_000_000, uncapped.effectiveSize)
        assertNull(uncapped.modelSize)
        assertEquals(0.467, uncapped.share, 0.0001)

        val wider = SessionUsage(used = 100_000, size = 200_000, autoCompactWindow = 500_000)
        assertEquals(200_000, wider.effectiveSize)
        assertNull(wider.modelSize)
        assertEquals(0.5, wider.share, 0.0001)

        val overCap = SessionUsage(used = 550_000, size = 1_000_000, autoCompactWindow = 500_000)
        assertEquals(1.0, overCap.share, 0.0001)

        val breakdown = ModelJson.decodeFromJsonElement<ContextBreakdown>(
            YuyuJson.parseToJsonElement(
                """{"used":467000,"size":1000000,"autoCompactWindow":500000,"categories":[],"lists":[],"observedAt":1}""",
            ),
        )
        assertEquals(500_000, breakdown.autoCompactWindow)
        assertEquals(500_000, breakdown.effectiveSize)
    }
}
