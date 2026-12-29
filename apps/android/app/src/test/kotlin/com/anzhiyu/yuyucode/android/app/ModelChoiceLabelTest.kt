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

    @Test
    fun `formatProviderChoicesInText matches registered ids with brackets, parens, CJK, and word boundaries`() {
        val relayProvider = HostModelProvider(
            id = "prov-relay",
            name = "Relay",
            endpoints = ProviderEndpoints(anthropic = "https://api.relay.example/anthropic"),
            models = listOf(
                ProviderModel(id = "claude-opus-4-6[1m]", name = "Claude Opus 4.6 (1M)", enabled = true),
                ProviderModel(id = "claude-opus-4-6", name = "Claude Opus 4.6", enabled = true),
                ProviderModel(id = "qwen-plus(v2)", name = "Qwen Plus V2", enabled = true),
                ProviderModel(id = "中文模型", name = "中文展示名", enabled = true),
                ProviderModel(id = "gpt-4", name = "GPT-4", enabled = true),
                ProviderModel(id = "gpt-4o", name = "GPT-4o", enabled = true),
            ),
        )
        val shortOnlyProvider = HostModelProvider(
            id = "prov-short",
            name = "ShortOnly",
            endpoints = ProviderEndpoints(anthropic = "https://api.short.example/anthropic"),
            models = listOf(ProviderModel(id = "gpt-4", name = "GPT-4", enabled = true)),
        )
        val state = hostState(providers = listOf(relayProvider, shortOnlyProvider))

        val opus1m = AgentProviderRouting.encodeProviderModelChoice("prov-relay", "claude-opus-4-6[1m]")
        val parenV2 = AgentProviderRouting.encodeProviderModelChoice("prov-relay", "qwen-plus(v2)")
        val cjkId = AgentProviderRouting.encodeProviderModelChoice("prov-relay", "中文模型")
        val gpt4 = AgentProviderRouting.encodeProviderModelChoice("prov-relay", "gpt-4")
        val gpt4o = AgentProviderRouting.encodeProviderModelChoice("prov-relay", "gpt-4o")
        val shortGpt4 = AgentProviderRouting.encodeProviderModelChoice("prov-short", "gpt-4")
        val shortGpt4o = AgentProviderRouting.encodeProviderModelChoice("prov-short", "gpt-4o")

        assertEquals(
            "Relay · Claude Opus 4.6 (1M)不在候选池中",
            state.formatProviderChoicesInText("${opus1m}不在候选池中"),
        )
        assertEquals(
            "Relay · Qwen Plus V2不在候选池中",
            state.formatProviderChoicesInText("${parenV2}不在候选池中"),
        )
        assertEquals(
            "Relay · 中文展示名不可用",
            state.formatProviderChoicesInText("${cjkId}不可用"),
        )
        assertEquals(
            "Relay · GPT-4o和Relay · GPT-4不可用",
            state.formatProviderChoicesInText("${gpt4o}和${gpt4}不可用"),
        )
        assertEquals(
            "ShortOnly · gpt-4o和ShortOnly · GPT-4不可用",
            state.formatProviderChoicesInText("${shortGpt4o}和${shortGpt4}不可用"),
        )
    }

    @Test
    fun `selectableModelChoices filters disabled, missingUpstream, and cleared providers`() {
        val mixedProvider = HostModelProvider(
            id = "prov-mixed",
            name = "Mixed",
            endpoints = ProviderEndpoints(anthropic = "https://api.mixed.example/anthropic"),
            models = listOf(
                ProviderModel(id = "model-on", name = "Model On", enabled = true),
                ProviderModel(id = "model-off", name = "Model Off", enabled = false),
                ProviderModel(id = "model-gone", name = "Model Gone", enabled = true, missingUpstream = true),
            ),
        )
        val clearedProvider = HostModelProvider(
            id = "prov-cleared",
            name = "Cleared",
            endpoints = ProviderEndpoints(anthropic = "https://api.cleared.example/anthropic"),
            models = listOf(
                ProviderModel(id = "disabled-a", name = "Disabled A", enabled = false),
                ProviderModel(id = "disabled-b", name = "Disabled B", enabled = false),
            ),
            modelsPicked = true,
        )
        val state = hostState(providers = listOf(mixedProvider, clearedProvider)).copy(
            agentProviders = mapOf(
                "claude-code" to AgentProvidersConfig(
                    bindings = listOf(
                        AgentProviderBinding(providerId = "prov-mixed", mainModel = "model-on"),
                        AgentProviderBinding(providerId = "prov-cleared", mainModel = "disabled-a"),
                    ),
                    officialDisabled = true,
                ),
            ),
        )

        val choices = state.selectableModelChoices("claude-code")
        assertEquals(
            listOf(AgentProviderRouting.encodeProviderModelChoice("prov-mixed", "model-on")),
            choices.map { it.value },
        )
        assertEquals(listOf("Mixed · Model On"), choices.map { it.name })
        assertEquals(choices.map { it.value }, state.selectableModels("claude-code").map { it.value })

        val legacy = state.copy(providers = listOf(mixedProvider, clearedProvider.copy(modelsPicked = null)))
        assertEquals(
            listOf(
                AgentProviderRouting.encodeProviderModelChoice("prov-mixed", "model-on"),
                AgentProviderRouting.encodeProviderModelChoice("prov-cleared", "disabled-a"),
                AgentProviderRouting.encodeProviderModelChoice("prov-cleared", "disabled-b"),
            ),
            legacy.selectableModels("claude-code").map { it.value },
        )
        val unpicked = state.copy(providers = listOf(mixedProvider, clearedProvider.copy(modelsPicked = false)))
        assertEquals(
            legacy.selectableModels("claude-code").map { it.value },
            unpicked.selectableModels("claude-code").map { it.value },
        )
    }

    @Test
    fun `selectableEffortOption hides non-reasoning, uses custom provider levels, and keeps official models`() {
        val relayProvider = HostModelProvider(
            id = "prov-relay",
            name = "Relay",
            endpoints = ProviderEndpoints(anthropic = "https://api.relay.example/anthropic"),
            models = listOf(
                ProviderModel(id = "plain-chat", name = "Plain Chat", reasoning = false, enabled = true),
                ProviderModel(
                    id = "reason-pro",
                    name = "Reason Pro",
                    reasoning = true,
                    reasoningLevels = listOf("low", "high", "max"),
                    enabled = true,
                ),
            ),
        )
        val state = hostState(providers = listOf(relayProvider))
        val noReasoning = AgentProviderRouting.encodeProviderModelChoice("prov-relay", "plain-chat")
        val customLevels = AgentProviderRouting.encodeProviderModelChoice("prov-relay", "reason-pro")

        assertNull(state.selectableEffortOption("claude-code", noReasoning))
        assertEquals(
            listOf("low", "high", "max"),
            state.selectableEffortOption("claude-code", customLevels)?.choices?.map { it.value },
        )
        assertEquals(
            listOf("low", "medium", "high"),
            state.selectableEffortOption("claude-code", "claude-sonnet-4-6")?.choices?.map { it.value },
        )
    }

    @Test
    fun `selectableEffortOption matches desktop option id and levels for opencode and deepseek`() {
        val provider = HostModelProvider(
            id = "prov-multi",
            name = "Multi",
            endpoints = ProviderEndpoints(chat = "https://api.multi.example/v1"),
            models = listOf(
                ProviderModel(
                    id = "oc-custom",
                    name = "OC Custom",
                    reasoning = true,
                    reasoningLevels = listOf("none", "minimal", "high"),
                    enabled = true,
                ),
                ProviderModel(id = "oc-default", name = "OC Default", reasoning = true, enabled = true),
                ProviderModel(
                    id = "ds-custom",
                    name = "DS Custom",
                    reasoning = true,
                    reasoningLevels = listOf("none", "minimal", "xhigh"),
                    enabled = true,
                ),
                ProviderModel(id = "ds-default", name = "DS Default", reasoning = true, enabled = true),
                ProviderModel(
                    id = "ds-off-only",
                    name = "DS Off Only",
                    reasoning = true,
                    reasoningLevels = listOf("none"),
                    enabled = true,
                ),
            ),
        )
        val deepseekCached = AgentOptions(
            agentId = "deepseek",
            config = emptyList(),
            levels = mapOf(
                "ds-default" to ConfigOption(
                    id = "thought_level",
                    name = "Thinking",
                    category = ConfigOption.Category.THOUGHT_LEVEL,
                    type = "select",
                    value = ConfigValue.Text("low"),
                    choices = listOf(ConfigOption.Choice("low", "Low")),
                ),
            ),
        )
        val state = hostState(providers = listOf(provider), agentOptions = listOf(deepseekCached))

        val ocCustom = state.selectableEffortOption(
            "opencode",
            AgentProviderRouting.encodeProviderModelChoice("prov-multi", "oc-custom"),
        )
        assertEquals("effort", ocCustom?.id)
        assertEquals(listOf("default", "none", "minimal", "high"), ocCustom?.choices?.map { it.value })
        assertEquals("default", ocCustom?.stringValue)

        val ocDefault = state.selectableEffortOption(
            "opencode",
            AgentProviderRouting.encodeProviderModelChoice("prov-multi", "oc-default"),
        )
        assertEquals("effort", ocDefault?.id)
        assertEquals(listOf("default", "low", "medium", "high", "max"), ocDefault?.choices?.map { it.value })
        assertEquals("default", ocDefault?.stringValue)

        val dsCustom = state.selectableEffortOption(
            "deepseek",
            AgentProviderRouting.encodeProviderModelChoice("prov-multi", "ds-custom"),
        )
        assertEquals("effort", dsCustom?.id)
        assertEquals(listOf("off", "minimal", "xhigh"), dsCustom?.choices?.map { it.value })
        assertEquals("minimal", dsCustom?.stringValue)

        val dsDefault = state.selectableEffortOption(
            "deepseek",
            AgentProviderRouting.encodeProviderModelChoice("prov-multi", "ds-default"),
        )
        assertEquals("effort", dsDefault?.id)
        assertEquals(listOf("low", "medium", "high", "max"), dsDefault?.choices?.map { it.value })
        assertEquals("medium", dsDefault?.stringValue)

        assertNull(
            state.selectableEffortOption(
                "deepseek",
                AgentProviderRouting.encodeProviderModelChoice("prov-multi", "ds-off-only"),
            ),
        )
    }
}
