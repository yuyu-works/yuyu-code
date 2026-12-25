package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentProviderBinding
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.AgentProvidersConfig
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.ProviderEndpoints
import com.anzhiyu.yuyucode.kit.model.ProviderModel

class ModelChoiceLabelTest {

    private fun deepSeekProvider(): HostModelProvider = HostModelProvider(
        id = "prov-deepseek",
        name = "DeepSeek",
        endpoints = ProviderEndpoints(
            anthropic = "https://api.deepseek.com/anthropic",
            chat = "https://api.deepseek.com/v1",
        ),
        models = listOf(
            ProviderModel(
                id = "deepseek-chat",
                name = "DeepSeek V3",
                reasoning = true,
                reasoningLevels = listOf("low", "medium", "high"),
                enabled = true,
            ),
        ),
    )

    private fun claudeOptions(): AgentOptions = AgentOptions(
        agentId = "claude-code",
        config = listOf(
            ConfigOption(
                id = "model",
                name = "Model",
                category = ConfigOption.Category.MODEL,
                type = "select",
                value = ConfigValue.Text("claude-sonnet-4-6"),
                choices = listOf(
                    ConfigOption.Choice("claude-sonnet-4-6", "Sonnet 4.6"),
                    ConfigOption.Choice("claude-opus-4-6", "Opus 4.6"),
                ),
            ),
            ConfigOption(
                id = "thought_level",
                name = "Effort",
                category = ConfigOption.Category.THOUGHT_LEVEL,
                type = "select",
                value = ConfigValue.Text("medium"),
                choices = listOf(
                    ConfigOption.Choice("low", "Low"),
                    ConfigOption.Choice("medium", "Medium"),
                    ConfigOption.Choice("high", "High"),
                ),
            ),
        ),
    )

    private fun hostState(
        providers: List<HostModelProvider> = listOf(deepSeekProvider()),
        agentOptions: List<AgentOptions> = listOf(claudeOptions()),
    ): HostUiState = HostUiState(
        id = "host-1",
        name = "Studio",
        providers = providers,
        agentOptions = agentOptions,
    )

    @Test
    fun `formatModelChoiceLabel formats active provider, deleted provider, official, and unknown models`() {
        val state = hostState()
        val encodedActive = AgentProviderRouting.encodeProviderModelChoice("prov-deepseek", "deepseek-chat")
        val encodedDeleted = AgentProviderRouting.encodeProviderModelChoice("prov-removed", "deepseek-reasoner")

        val activeLabel = state.formatModelChoiceLabel("claude-code", encodedActive)
        assertEquals("DeepSeek · DeepSeek V3", activeLabel)
        assertEquals("DeepSeek V3", state.formatModelChoiceLabel("claude-code", encodedActive, includeProvider = false))
        assertNotNull(activeLabel)
        assertFalse(activeLabel!!.contains("kettu-provider:"))

        val deletedLabel = state.formatModelChoiceLabel("claude-code", encodedDeleted)
        assertEquals("deepseek-reasoner", deletedLabel)
        assertNotNull(deletedLabel)
        assertFalse(deletedLabel!!.contains("kettu-provider:"))

        val officialLabel = state.formatModelChoiceLabel("claude-code", "claude-sonnet-4-6")
        assertEquals("Sonnet 4.6", officialLabel)
        assertFalse(officialLabel!!.contains("kettu-provider:"))

        val unknownLabel = state.formatModelChoiceLabel("claude-code", "custom-unlisted-model")
        assertEquals("custom-unlisted-model", unknownLabel)
        assertFalse(unknownLabel!!.contains("kettu-provider:"))

        assertNull(state.formatModelChoiceLabel("claude-code", null))
        assertNull(state.formatModelChoiceLabel("claude-code", "   "))
    }

    @Test
    fun `formatEffortChoiceLabel resolves official, active provider, and deleted provider efforts`() {
        val state = hostState()
        val encodedActive = AgentProviderRouting.encodeProviderModelChoice("prov-deepseek", "deepseek-chat")
        val encodedDeleted = AgentProviderRouting.encodeProviderModelChoice("prov-removed", "deepseek-reasoner")

        assertEquals("High", state.formatEffortChoiceLabel("claude-code", "claude-sonnet-4-6", "high"))
        assertEquals("High", state.formatEffortChoiceLabel("claude-code", encodedActive, "high"))
        assertEquals("High", state.formatEffortChoiceLabel("claude-code", encodedDeleted, "high"))
        val emptyOptionsState = hostState(agentOptions = emptyList())
        assertEquals("High", emptyOptionsState.formatEffortChoiceLabel("claude-code", encodedActive, "high"))
        assertEquals("High", emptyOptionsState.formatEffortChoiceLabel("claude-code", encodedDeleted, "high"))
        assertEquals("custom-tier", state.formatEffortChoiceLabel("claude-code", "claude-sonnet-4-6", "custom-tier"))
        assertNull(state.formatEffortChoiceLabel("claude-code", encodedActive, null))
    }

    @Test
    fun `formatProviderChoicesInText replaces embedded kettu-provider tokens while keeping punctuation`() {
        val state = hostState()
        val active = AgentProviderRouting.encodeProviderModelChoice("prov-deepseek", "deepseek-chat")
        val deleted = AgentProviderRouting.encodeProviderModelChoice("prov-removed", "qwen-max")
        val raw =
            "Claude Code with \"$active\" is not in this task's Auto candidate pool " +
                "(allowed: claude-code:$active, opencode:$deleted)."

        val formatted = state.formatProviderChoicesInText(raw)
        assertEquals(
            "Claude Code with \"DeepSeek · DeepSeek V3\" is not in this task's Auto candidate pool " +
                "(allowed: claude-code:DeepSeek · DeepSeek V3, opencode:qwen-max).",
            formatted,
        )
        assertFalse(formatted.contains("kettu-provider:"))
    }

    @Test
    fun `selectableModelChoices keeps bound provider models and retains deleted currentModel`() {
        val active = AgentProviderRouting.encodeProviderModelChoice("prov-deepseek", "deepseek-chat")
        val deleted = AgentProviderRouting.encodeProviderModelChoice("prov-removed", "deepseek-reasoner")
        val state = hostState().copy(
            agentProviders = mapOf(
                "claude-code" to AgentProvidersConfig(
                    bindings = listOf(AgentProviderBinding(providerId = "prov-deepseek", mainModel = "deepseek-chat")),
                    officialDisabled = false,
                ),
            ),
        )

        val fresh = state.selectableModelChoices("claude-code")
        assertEquals(listOf(active, "claude-sonnet-4-6", "claude-opus-4-6"), fresh.map { it.value })

        val withDeleted = state.selectableModelChoices("claude-code", deleted)
        assertEquals(deleted, withDeleted.first().value)
        assertEquals("deepseek-reasoner", withDeleted.first().name)
        assertTrue(withDeleted.any { it.value == active })
    }

    @Test
    fun `formatProviderChoicesInText handles CJK, punctuation, brackets, backticks, model chars, and dollar names`() {
        val dollarProvider = HostModelProvider(
            id = "prov-dollar",
            name = "Pay${'$'}1",
            endpoints = ProviderEndpoints(anthropic = "https://api.example.com/anthropic"),
            models = listOf(ProviderModel(id = "m1", name = "Model${'$'}&Pro", enabled = true)),
        )
        val state = hostState(providers = listOf(deepSeekProvider(), dollarProvider))
        val active = AgentProviderRouting.encodeProviderModelChoice("prov-deepseek", "deepseek-chat")
        val deleted = AgentProviderRouting.encodeProviderModelChoice("prov-removed", "qwen-max")
        val complex = AgentProviderRouting.encodeProviderModelChoice(
            "prov-removed",
            "org/qwen2.5:7b_instruct@2026+fast",
        )
        val dollarToken = AgentProviderRouting.encodeProviderModelChoice("prov-dollar", "m1")

        assertEquals(
            "DeepSeek · DeepSeek V3不在候选池中",
            state.formatProviderChoicesInText("${active}不在候选池中"),
        )
        assertEquals(
            "\u201CDeepSeek · DeepSeek V3\u201D不在候选池中",
            state.formatProviderChoicesInText("\u201C${active}\u201D不在候选池中"),
        )
        assertEquals(
            "（可用：DeepSeek · DeepSeek V3，qwen-max）",
            state.formatProviderChoicesInText("（可用：${active}，${deleted}）"),
        )
        assertEquals(
            "可用：DeepSeek · DeepSeek V3、qwen-max。",
            state.formatProviderChoicesInText("可用：${active}、${deleted}。"),
        )
        assertEquals(
            "[DeepSeek · DeepSeek V3] {qwen-max} `DeepSeek · DeepSeek V3`",
            state.formatProviderChoicesInText("[$active] {$deleted} `$active`"),
        )
        assertEquals(
            "DeepSeek · DeepSeek V3qwen-max",
            state.formatProviderChoicesInText("$active$deleted"),
        )
        assertEquals(
            "(org/qwen2.5:7b_instruct@2026+fast.) org/qwen2.5:7b_instruct@2026+fast: org/qwen2.5:7b_instruct@2026+fast! org/qwen2.5:7b_instruct@2026+fast?",
            state.formatProviderChoicesInText("($complex.) $complex: $complex! $complex?"),
        )
        assertEquals(
            "Using Pay${'$'}1 · Model${'$'}&Pro.",
            state.formatProviderChoicesInText("Using $dollarToken."),
        )
    }

    @Test
    fun `static AgentProviderRouting formatters decode choices while hostState is offline`() {
        val encoded = AgentProviderRouting.encodeProviderModelChoice("prov-deepseek", "deepseek-chat")
        val offlineModel = AgentProviderRouting.formatModelChoiceLabel(encoded)
        assertEquals("deepseek-chat", offlineModel)
        assertFalse(offlineModel!!.contains("kettu-provider:"))
        assertEquals("High", AgentProviderRouting.formatEffortChoiceLabel("claude-code", encoded, "high"))
        assertNull(AgentProviderRouting.formatModelChoiceLabel("   "))
    }
}
