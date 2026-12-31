package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class ModelPickerNoModelsNoticeTest {
    @Test
    fun `effort without models shows ordinary notice on current and unknown hosts`() {
        val effortOnly = listOf(
            ConfigOption(
                id = "thought_level",
                name = "Reasoning effort",
                category = ConfigOption.Category.THOUGHT_LEVEL,
                type = "select",
                value = ConfigValue.Text("medium"),
                choices = listOf(
                    ConfigOption.Choice(value = "low", name = "Low"),
                    ConfigOption.Choice(value = "medium", name = "Medium"),
                ),
            ),
        )
        assertEquals(1, effortOnly.size)

        for (version in listOf("0.2.19", "0.2.20", "1.0.0", "0.0.0", "v0.0.0", "0.0.0-dev", "", null, "dev")) {
            assertEquals(
                ModelPickerNoModelsNotice.AGENT_MANAGED,
                resolveModelPickerNoModelsNotice(
                    hasModels = false,
                    agentId = "openclaw",
                    hostVersion = version,
                ),
                "version=$version",
            )
        }
    }

    @Test
    fun `openclaw on older host shows update notice across profiles and explicit harnessId`() {
        assertEquals(
            ModelPickerNoModelsNotice.UPDATE_HOST,
            resolveModelPickerNoModelsNotice(
                hasModels = false,
                agentId = "openclaw",
                hostVersion = "0.2.18",
            ),
        )
        assertEquals(
            ModelPickerNoModelsNotice.UPDATE_HOST,
            resolveModelPickerNoModelsNotice(
                hasModels = false,
                agentId = "openclaw~work",
                hostVersion = "0.2.17",
            ),
        )
        assertEquals(
            ModelPickerNoModelsNotice.UPDATE_HOST,
            resolveModelPickerNoModelsNotice(
                hasModels = false,
                agentId = "custom-openclaw",
                harnessId = "openclaw",
                hostVersion = "v0.2.14",
            ),
        )
    }

    @Test
    fun `non-openclaw agent on older host uses ordinary notice`() {
        assertEquals(
            ModelPickerNoModelsNotice.AGENT_MANAGED,
            resolveModelPickerNoModelsNotice(
                hasModels = false,
                agentId = "codex",
                hostVersion = "0.2.18",
            ),
        )
        assertEquals(
            ModelPickerNoModelsNotice.AGENT_MANAGED,
            resolveModelPickerNoModelsNotice(
                hasModels = false,
                agentId = "claude-code~work",
                hostVersion = "0.2.14",
            ),
        )
    }

    @Test
    fun `loading offline signed out official disabled and available models suppress notice`() {
        assertEquals(
            ModelPickerNoModelsNotice.NONE,
            resolveModelPickerNoModelsNotice(
                hasModels = true,
                agentId = "openclaw",
                hostVersion = "0.2.18",
            ),
        )
        assertEquals(
            ModelPickerNoModelsNotice.NONE,
            resolveModelPickerNoModelsNotice(
                hasModels = false,
                loading = true,
                agentId = "openclaw",
                hostVersion = "0.2.18",
            ),
        )
        assertEquals(
            ModelPickerNoModelsNotice.NONE,
            resolveModelPickerNoModelsNotice(
                hasModels = false,
                isOnline = false,
                agentId = "openclaw",
                hostVersion = "0.2.18",
            ),
        )
        assertEquals(
            ModelPickerNoModelsNotice.NONE,
            resolveModelPickerNoModelsNotice(
                hasModels = false,
                signedOut = true,
                agentId = "openclaw",
                hostVersion = "0.2.18",
            ),
        )
        assertEquals(
            ModelPickerNoModelsNotice.NONE,
            resolveModelPickerNoModelsNotice(
                hasModels = false,
                officialDisabled = true,
                agentId = "openclaw",
                hostVersion = "0.2.18",
            ),
        )
    }

    @Test
    fun `load failure suppresses notice for every agent and host version`() {
        val cases = listOf(
            Triple("claude-code", "0.2.19", ModelPickerNoModelsNotice.AGENT_MANAGED),
            Triple("codex", "0.2.19", ModelPickerNoModelsNotice.AGENT_MANAGED),
            Triple("openclaw", "0.2.19", ModelPickerNoModelsNotice.AGENT_MANAGED),
            Triple("openclaw", "0.2.18", ModelPickerNoModelsNotice.UPDATE_HOST),
        )
        for ((agentId, version, expectedWhenLoaded) in cases) {
            assertEquals(
                ModelPickerNoModelsNotice.NONE,
                resolveModelPickerNoModelsNotice(
                    hasModels = false,
                    loadFailed = true,
                    agentId = agentId,
                    hostVersion = version,
                ),
                "loadFailed=true agent=$agentId version=$version",
            )
            assertEquals(
                expectedWhenLoaded,
                resolveModelPickerNoModelsNotice(
                    hasModels = false,
                    loadFailed = false,
                    agentId = agentId,
                    hostVersion = version,
                ),
                "loadFailed=false agent=$agentId version=$version",
            )
        }
    }
}
