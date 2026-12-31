package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.pinStep
import com.anzhiyu.yuyucode.kit.client.pinWorkflowStep
import com.anzhiyu.yuyucode.kit.client.startTask
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import java.io.File
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class StepPickTest {
    private fun loadStepPickSamples(): JsonObject {
        val text = StepPickTest::class.java.getResourceAsStream("/step-pick-samples.json")
            ?.bufferedReader()
            ?.use { it.readText() }
            ?: listOf(
                File("../../src/shared/yuyu/step-pick-samples.json"),
                File("../../../src/shared/yuyu/step-pick-samples.json"),
            ).firstOrNull { it.isFile }?.readText()
            ?: error("step-pick-samples.json fixture not found")
        return YuyuJson.parseToJsonElement(text).jsonObject
    }

    private fun decodeOptPick(el: JsonElement?): StepPick? {
        if (el == null || el is JsonNull) return null
        return YuyuJson.decodeFromJsonElement<StepPick>(el)
    }

    private fun assertJsonExact(expected: JsonElement, actual: JsonElement, label: String) {
        assertEquals(expected, actual, "JSON mismatch for $label")
        if (expected is JsonObject && actual is JsonObject) {
            assertEquals(expected.keys, actual.keys, "Key presence mismatch for $label")
            for (k in expected.keys) {
                assertEquals(expected.getValue(k), actual.getValue(k), "Value mismatch for $label.$k")
            }
        }
    }

    @Test
    fun `shared step-pick samples match host phoneStepPick rules`() {
        val cases = loadStepPickSamples().getValue("cases").jsonArray
        assertEquals(15, cases.size)
        for (raw in cases) {
            val obj = raw.jsonObject
            val name = obj.getValue("name").jsonPrimitive.content
            val pick = decodeOptPick(obj["pick"])
            val own = decodeOptPick(obj["own"])
            val workflow = decodeOptPick(obj["workflow"])
            val expected = obj.getValue("sent")

            val result = phoneStepPick(pick, own = own, workflow = workflow)
            val wire: JsonElement = result?.toWireJson() ?: JsonNull
            assertJsonExact(expected, wire, "$name (toWireJson)")
            val encoded: JsonElement = result?.let { YuyuJson.encodeToJsonElement(it) } ?: JsonNull
            assertJsonExact(expected, encoded, "$name (serializer)")
        }
    }

    @Test
    fun `preserves omitted null valid and unrecognized extra fields and tolerates broken entries`() {
        val rawPins = buildJsonObject {
            put("omitted", buildJsonObject {
                put("agentId", "claude-code")
                put("model", "sonnet")
                put("effort", JsonNull)
            })
            put("cleared", buildJsonObject {
                put("agentId", "claude-code")
                put("model", "opus")
                put("effort", "high")
                put("fast", JsonNull)
                put("serviceTier", JsonNull)
                put("host", JsonNull)
                put("project", JsonNull)
                put("permissionMode", JsonNull)
            })
            put("valid", buildJsonObject {
                put("agentId", "claude-code")
                put("model", "opus")
                put("effort", "high")
                put("fast", false)
                put("serviceTier", "ultrafast")
                put("host", "studio")
                put("project", "/srv/api")
                put("permissionMode", "ask")
            })
            put("unrecognized", buildJsonObject {
                put("agentId", "codex")
                put("model", "gpt")
                put("effort", JsonNull)
                put("fast", "turbo")
                put("serviceTier", 42)
                put("host", JsonArray(listOf(JsonPrimitive("a"), JsonPrimitive("b"))))
                put("project", buildJsonObject { put("nested", true) })
                put("permissionMode", 99)
            })
        }

        val withBrokenPins = JsonObject(
            rawPins + mapOf(
                "brokenBool" to JsonPrimitive(false),
                "brokenEmpty" to JsonObject(emptyMap()),
            ),
        )

        val wfEntryJson = buildJsonObject {
            put("id", "ship")
            put("name", "Ship")
            put("pins", withBrokenPins)
        }
        val wfEntry = YuyuJson.decodeFromJsonElement<WorkflowEntry>(wfEntryJson)
        assertEquals(rawPins.keys, wfEntry.pins.keys)

        val taskJson = buildJsonObject {
            put("id", "t-1")
            put("projectPath", "/srv/api")
            put("title", "Ship")
            put("workflowId", "ship")
            put("workflowName", "Ship")
            put("text", "Go")
            put("pace", "balanced")
            put("workflow", buildJsonObject { put("name", "Ship") })
            put("workflowHash", "h1")
            put("pins", withBrokenPins)
            put("stepModel", buildJsonObject {
                put("mode", "locked")
                put("pick", rawPins.getValue("unrecognized"))
            })
        }
        val task = YuyuJson.decodeFromJsonElement<TaskView>(taskJson)
        assertEquals(rawPins.keys, task.pins.keys)
        assertEquals(wfEntry.pins["unrecognized"], task.lockedPick)

        for ((name, expected) in rawPins) {
            val fromWf = wfEntry.pins[name]
            val fromTask = task.pins[name]
            assertNotNull(fromWf, "missing $name on WorkflowEntry")
            assertEquals(fromWf, fromTask, "WorkflowEntry vs TaskView mismatch for $name")
            assertJsonExact(expected, fromWf!!.toWireJson(), "roundtrip $name")
        }

        // Omitted vs explicit null stay distinct in extra map.
        assertFalse("host" in wfEntry.pins.getValue("omitted").extra)
        assertTrue("host" in wfEntry.pins.getValue("cleared").extra)
        assertEquals(JsonNull, wfEntry.pins.getValue("cleared").extra["host"])

        // Broken lockedPick does not drop the whole TaskView.
        val brokenLocked = YuyuJson.decodeFromJsonElement<TaskView>(
            JsonObject(
                taskJson + ("stepModel" to buildJsonObject {
                    put("mode", "locked")
                    put("pick", JsonPrimitive(false))
                }),
            ),
        )
        assertNull(brokenLocked.lockedPick)
        assertEquals(rawPins.keys, brokenLocked.pins.keys)
    }

    @Test
    fun `three call sites send expected wire payloads`() = runTest {
        val wfPin = YuyuJson.decodeFromJsonElement<StepPick>(buildJsonObject {
            put("agentId", "claude-code")
            put("model", "opus")
            put("effort", "high")
            put("fast", true)
            put("serviceTier", "ultrafast")
            put("host", "studio")
            put("project", "/srv/wf")
            put("permissionMode", "ask")
        })
        val taskPin = YuyuJson.decodeFromJsonElement<StepPick>(buildJsonObject {
            put("agentId", "claude-code")
            put("model", "opus")
            put("effort", "high")
            put("fast", false)
            put("host", "mini")
            put("project", JsonNull)
            put("permissionMode", "read-only")
        })
        val chosen = StepPick(agentId = "claude-code", model = "sonnet", effort = null)

        val taskReply = """
            {
              "id": "t-1", "projectPath": "/srv/wf", "title": "Ship",
              "workflowId": "ship", "workflowName": "Ship",
              "text": "Go", "pace": "balanced",
              "workflow": { "name": "Ship" }, "workflowHash": "h1"
            }
        """.trimIndent()
        val wfReply = """{ "id": "ship", "name": "Ship" }"""
        val channel = FixtureChannel()
            .respondJson("tasks.pin", taskReply)
            .respondJson("workflows.pin", wfReply)
            .respondJson("tasks.start", taskReply)
        val client = HostClient(channel)

        // 1a. Task step with own task pin + workflow pin.
        client.pinStep("t-1", "build", phoneStepPick(chosen, own = taskPin, workflow = wfPin))
        assertJsonExact(
            buildJsonObject {
                put("host", "mini")
                put("project", JsonNull)
                put("permissionMode", "read-only")
                put("fast", false)
                put("agentId", "claude-code")
                put("model", "sonnet")
                put("effort", JsonNull)
            },
            channel.lastRequest!!.params.getValue("pick"),
            "task pin with own",
        )

        // 1b. Task step without own task pin, with workflow pin.
        client.pinStep("t-1", "build", phoneStepPick(chosen, own = null, workflow = wfPin))
        assertJsonExact(
            buildJsonObject {
                put("fast", true)
                put("serviceTier", "ultrafast")
                put("agentId", "claude-code")
                put("model", "sonnet")
                put("effort", JsonNull)
            },
            channel.lastRequest!!.params.getValue("pick"),
            "task pin without own",
        )

        // 2. Workflow page step: own is workflow pin, no workflow fallback.
        client.pinWorkflowStep("ship", "build", phoneStepPick(chosen, own = wfPin))
        assertJsonExact(
            buildJsonObject {
                put("host", "studio")
                put("project", "/srv/wf")
                put("permissionMode", "ask")
                put("fast", true)
                put("serviceTier", "ultrafast")
                put("agentId", "claude-code")
                put("model", "sonnet")
                put("effort", JsonNull)
            },
            channel.lastRequest!!.params.getValue("pick"),
            "workflow page pin",
        )

        // 3. New task step: own is null, workflow is workflow pin.
        val startPin = phoneStepPick(chosen, own = null, workflow = wfPin)!!
        client.startTask(
            TaskStart(
                projectPath = "/srv/wf",
                workflowId = "ship",
                text = "Go",
                agentId = "claude-code",
                pins = mapOf("build" to startPin),
            ),
        )
        assertJsonExact(
            buildJsonObject {
                put("fast", true)
                put("serviceTier", "ultrafast")
                put("agentId", "claude-code")
                put("model", "sonnet")
                put("effort", JsonNull)
            },
            channel.lastRequest!!.params.getValue("pins").jsonObject.getValue("build"),
            "startTask pin",
        )
    }

    @Test
    fun `workflowStartOptions matches all 12 permission mode table cases`() {
        data class Case(
            val agentId: String,
            val optionId: String,
            val choices: List<String>,
            val given: String,
            val picked: String?,
            val kept: Boolean,
        )

        val cases = listOf(
            Case("claude-code", "mode", listOf("default", "acceptEdits", "auto", "bypassPermissions"), "auto", null, false),
            Case("claude-code", "mode", listOf("default", "acceptEdits", "auto", "bypassPermissions"), "auto", "default", true),
            Case("claude-code", "mode", listOf("default", "acceptEdits", "auto", "bypassPermissions"), "default", "auto", false),
            Case("claude-code", "mode", listOf("default", "acceptEdits", "auto", "bypassPermissions"), "auto", "auto", true),
            Case("claude-code~work", "mode", listOf("default", "acceptEdits", "auto", "bypassPermissions"), "acceptEdits", "bypassPermissions", false),
            Case("codex", "mode", listOf("read-only", "workspace-write", "agent", "agent-full-access"), "agent", "read-only", true),
            Case("droid", "autonomy_level", listOf("spec", "normal", "auto-low", "auto-medium", "auto-high"), "auto-high", "normal", true),
            Case("opencode", "mode", listOf("plan", "build", "yolo"), "build", "plan", true),
            Case("opencode", "mode", listOf("plan", "build", "yolo"), "plan", "build", true),
            Case("opencode", "mode", listOf("plan", "build", "yolo"), "build", "yolo", false),
            Case("kimi", "mode", listOf("default", "auto"), "default", "auto", false),
            Case("kimi", "mode", listOf("default", "auto"), "auto", "default", true),
        )

        for (c in cases) {
            val modeOpt = ConfigOption(
                id = c.optionId,
                name = "Mode",
                category = ConfigOption.Category.MODE,
                type = "select",
                value = ConfigValue.Text(c.choices.first()),
                choices = c.choices.map { ConfigOption.Choice(value = it, name = it) },
            )
            val agentOpts = AgentOptions(
                agentId = c.agentId,
                config = listOf(modeOpt),
                startMode = c.given,
            )
            val givenConfig = agentOpts.startConfig()
            val picks = c.picked?.let { mapOf(c.optionId to ConfigValue.Text(it)) } ?: emptyMap()
            val usedConfig = agentOpts.startConfig(picks)
            val startOpts = usedConfig.startValues(picks)
            // Normal session always carries the mode option.
            assertEquals(ConfigValue.Text(c.picked ?: c.given), startOpts[c.optionId], "session ${c.agentId} ${c.given}->${c.picked}")

            val wfOpts = workflowStartOptions(
                options = startOpts,
                picked = picks,
                givenConfig = givenConfig,
                agentId = c.agentId,
                hostVersion = "0.2.19",
                usedConfig = usedConfig,
            )
            if (c.kept) {
                assertEquals(ConfigValue.Text(c.picked!!), wfOpts[c.optionId], "expected keep for ${c.agentId} ${c.given}->${c.picked}")
            } else {
                assertFalse(c.optionId in wfOpts, "expected drop for ${c.agentId} ${c.given}->${c.picked}")
            }
        }
    }

    @Test
    fun `workflowStartOptions keeps collaboration_mode model effort and uses computer default not prepared session`() {
        val modelOpt = ConfigOption(
            id = "model",
            name = "Model",
            category = ConfigOption.Category.MODEL,
            type = "select",
            value = ConfigValue.Text("gpt-5"),
            choices = listOf(ConfigOption.Choice("gpt-5", "GPT-5")),
        )
        val effortOpt = ConfigOption(
            id = "effort",
            name = "Effort",
            category = ConfigOption.Category.THOUGHT_LEVEL,
            type = "select",
            value = ConfigValue.Text("high"),
            choices = listOf(ConfigOption.Choice("medium", "Medium"), ConfigOption.Choice("high", "High")),
        )
        val collabOpt = ConfigOption(
            id = "collaboration_mode",
            name = "Collaboration",
            category = ConfigOption.Category.OTHER,
            type = "select",
            value = ConfigValue.Text("default"),
            choices = listOf(ConfigOption.Choice("default", "Default"), ConfigOption.Choice("plan", "Plan")),
        )
        val modeOpt = ConfigOption(
            id = "mode",
            name = "Mode",
            category = ConfigOption.Category.MODE,
            type = "select",
            value = ConfigValue.Text("agent"),
            choices = listOf(
                ConfigOption.Choice("read-only", "Read-only"),
                ConfigOption.Choice("agent", "Agent"),
            ),
        )
        val agentOpts = AgentOptions(
            agentId = "codex",
            config = listOf(modelOpt, effortOpt, collabOpt, modeOpt),
            startMode = "agent",
        )
        val picks = mapOf("collaboration_mode" to ConfigValue.Text("plan"))
        val givenConfig = agentOpts.startConfig()
        val usedConfig = agentOpts.startConfig(picks)
        val startOpts = usedConfig.startValues(picks)

        // Normal session keeps mode and all other options.
        assertEquals(ConfigValue.Text("agent"), startOpts["mode"])
        assertEquals(ConfigValue.Text("plan"), startOpts["collaboration_mode"])
        assertEquals(ConfigValue.Text("gpt-5"), startOpts["model"])
        assertEquals(ConfigValue.Text("high"), startOpts["effort"])

        // Workflow drops unpicked mode but keeps collaboration_mode, model, effort.
        val wfOpts = workflowStartOptions(startOpts, picks, givenConfig, "codex", "0.2.19", usedConfig)
        assertFalse("mode" in wfOpts)
        assertEquals(ConfigValue.Text("plan"), wfOpts["collaboration_mode"])
        assertEquals(ConfigValue.Text("gpt-5"), wfOpts["model"])
        assertEquals(ConfigValue.Text("high"), wfOpts["effort"])

        // A prepared session mutated to a broader mode must not relax the computer's default baseline.
        val claudeMode = ConfigOption(
            id = "mode",
            name = "Mode",
            category = ConfigOption.Category.MODE,
            type = "select",
            value = ConfigValue.Text("default"),
            choices = listOf(ConfigOption.Choice("default", "Default"), ConfigOption.Choice("auto", "Auto")),
        )
        val claudeGiven = AgentOptions(agentId = "claude-code", config = listOf(claudeMode), startMode = "default").startConfig()
        val mutatedPrepared = listOf(claudeMode.copy(value = ConfigValue.Text("auto")))
        val autoPick = mapOf("mode" to ConfigValue.Text("auto"))
        val mutatedStart = mutatedPrepared.startValues(autoPick)
        val filtered = workflowStartOptions(mutatedStart, autoPick, claudeGiven, "claude-code", "0.2.19", mutatedPrepared)
        assertFalse("mode" in filtered)
    }
}
