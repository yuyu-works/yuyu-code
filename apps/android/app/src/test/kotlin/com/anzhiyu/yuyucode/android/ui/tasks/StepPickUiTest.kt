package com.anzhiyu.yuyucode.android.ui.tasks

import com.anzhiyu.yuyucode.android.ui.marketplace.WorkflowDetailPinAction
import com.anzhiyu.yuyucode.android.ui.marketplace.workflowDetailPinAction
import com.anzhiyu.yuyucode.android.ui.newsession.newSessionStepPin
import com.anzhiyu.yuyucode.android.ui.newsession.workflowStepDefaultChipLabel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.StepPick
import com.anzhiyu.yuyucode.kit.model.phoneStepPick
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class StepPickUiTest {
    private fun effortOption(vararg values: String): ConfigOption = ConfigOption(
        id = "effort",
        name = "Effort",
        category = ConfigOption.Category.THOUGHT_LEVEL,
        type = "select",
        value = ConfigValue.Text(values.first()),
        choices = values.map { ConfigOption.Choice(value = it, name = it) },
    )

    private fun claudeOptions(): AgentOptions = AgentOptions(
        agentId = "claude-code",
        config = listOf(
            ConfigOption(
                id = "model",
                name = "Model",
                category = ConfigOption.Category.MODEL,
                type = "select",
                value = ConfigValue.Text("opus"),
                choices = listOf(
                    ConfigOption.Choice(value = "opus", name = "Opus"),
                    ConfigOption.Choice(value = "sonnet", name = "Sonnet"),
                    ConfigOption.Choice(value = "haiku", name = "Haiku"),
                ),
            ),
            effortOption("low", "medium", "high"),
        ),
        levels = mapOf(
            "opus" to effortOption("low", "medium", "high", "max"),
            "sonnet" to effortOption("low", "medium", "high"),
        ),
        noLevels = listOf("haiku"),
    )

    @Test
    fun `task picker keeps effort when new model of same agent supports it`() {
        val current = StepPick(
            agentId = "claude-code",
            model = "opus",
            effort = "high",
            extra = mapOf(
                "fast" to JsonPrimitive(true),
                "host" to JsonPrimitive("studio"),
                "permissionMode" to JsonPrimitive("ask"),
            ),
        )
        val picked = buildTaskStepPick("claude-code", "sonnet", current, listOf(claudeOptions()))
        assertEquals("high", picked.effort)
        val sent = phoneStepPick(picked, own = current)!!
        assertEquals("sonnet", sent.model)
        assertEquals("high", sent.effort)
        assertEquals(JsonPrimitive(true), sent.extra["fast"])
        assertEquals(JsonPrimitive("studio"), sent.extra["host"])
        assertEquals(JsonPrimitive("ask"), sent.extra["permissionMode"])
    }

    @Test
    fun `task picker clears effort when new model lacks it or agent changes`() {
        val currentMax = StepPick(
            agentId = "claude-code",
            model = "opus",
            effort = "max",
            extra = mapOf("fast" to JsonPrimitive(true), "host" to JsonPrimitive("studio")),
        )
        // Sonnet lacks "max"
        val toSonnet = buildTaskStepPick("claude-code", "sonnet", currentMax, listOf(claudeOptions()))
        assertNull(toSonnet.effort)
        // Haiku has no effort levels at all
        val toHaiku = buildTaskStepPick("claude-code", "haiku", currentMax, listOf(claudeOptions()))
        assertNull(toHaiku.effort)
        // Switching agent always clears effort and drops speed while keeping host
        val toCodex = buildTaskStepPick("codex", "gpt", currentMax, listOf(claudeOptions()))
        assertNull(toCodex.effort)
        val sentCodex = phoneStepPick(toCodex, own = currentMax)!!
        assertEquals("codex", sentCodex.agentId)
        assertNull(sentCodex.effort)
        assertNull(sentCodex.extra["fast"])
        assertEquals(JsonPrimitive("studio"), sentCodex.extra["host"])
    }

    @Test
    fun `workflow detail sheet dismisses without request when tapping selected agent`() {
        val current = YuyuJson.decodeFromJsonElement<StepPick>(buildJsonObject {
            put("agentId", "claude-code")
            put("model", "opus")
            put("effort", "high")
            put("fast", true)
            put("host", "studio")
            put("project", JsonNull)
            put("permissionMode", "ask")
        })
        assertEquals(
            WorkflowDetailPinAction.DismissOnly,
            workflowDetailPinAction(currentPin = current, tappedAgentId = "claude-code"),
        )
        assertEquals(
            WorkflowDetailPinAction.DismissOnly,
            workflowDetailPinAction(currentPin = null, tappedAgentId = null),
        )
        assertEquals(
            WorkflowDetailPinAction.Send(null),
            workflowDetailPinAction(currentPin = current, tappedAgentId = null),
        )

        val switched = workflowDetailPinAction(currentPin = current, tappedAgentId = "codex")
        val expected = StepPick(
            agentId = "codex",
            model = null,
            effort = null,
            extra = mapOf(
                "host" to JsonPrimitive("studio"),
                "project" to JsonNull,
                "permissionMode" to JsonPrimitive("ask"),
            ),
        )
        assertEquals(WorkflowDetailPinAction.Send(expected), switched)
    }

    @Test
    fun `new session step default chip shows workflow pin or Auto and overrides via phoneStepPick`() {
        val agents = listOf(
            AgentStatus(id = "claude-code", name = "Claude Code", state = "ready"),
            AgentStatus(id = "codex", name = "Codex", state = "ready"),
        )
        val formatModel: (String, String?) -> String? = { _, model ->
            when (model) {
                "opus" -> "Claude Opus 4.6"
                else -> model
            }
        }
        assertEquals(
            "Auto",
            workflowStepDefaultChipLabel(null, agents, formatModel, "Auto"),
        )
        val pinnedWithModel = StepPick(
            agentId = "claude-code",
            model = "opus",
            effort = "high",
            extra = mapOf(
                "fast" to JsonPrimitive(true),
                "serviceTier" to JsonPrimitive("ultrafast"),
                "host" to JsonPrimitive("studio"),
                "permissionMode" to JsonPrimitive("ask"),
            ),
        )
        assertEquals(
            "Claude Code \u00B7 Claude Opus 4.6",
            workflowStepDefaultChipLabel(pinnedWithModel, agents, formatModel, "Auto"),
        )
        assertEquals(
            "Claude Code",
            workflowStepDefaultChipLabel(StepPick(agentId = "claude-code"), agents, formatModel, "Auto"),
        )

        // Picking another agent drops workflow speed and does not copy workflow host/permissionMode.
        val pickedOther = newSessionStepPin("codex", pinnedWithModel)
        assertEquals(StepPick(agentId = "codex", model = null, effort = null), pickedOther)

        // Picking same agent keeps only workflow speed, not host/permissionMode.
        val pickedSame = newSessionStepPin("claude-code", pinnedWithModel)
        assertEquals(
            StepPick(
                agentId = "claude-code",
                model = null,
                effort = null,
                extra = mapOf(
                    "fast" to JsonPrimitive(true),
                    "serviceTier" to JsonPrimitive("ultrafast"),
                ),
            ),
            pickedSame,
        )
    }
}
