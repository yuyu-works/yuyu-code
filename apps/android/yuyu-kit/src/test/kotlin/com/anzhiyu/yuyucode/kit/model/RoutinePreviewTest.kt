package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class RoutinePreviewTest {
    @Test
    fun reselectingTheBotAgentStillInheritsItsModelAndEffort() {
        val bot = BotView("b", "Bot", agentId = "codex", model = "special", effort = "high")
        val selection = RoutineAgentSelection("codex", emptyList()).onPickerResult("codex", followingBot = true)
        fun RoutineAgentSelection.preview() = previewOptions(bot, null).associate { it.id to it.value }
        assertEquals(ConfigValue.Text("special"), selection.preview()["model"])
        assertEquals(ConfigValue.Text("high"), selection.preview()["thought_level"])
        assertEquals(emptyList<RoutineOption>(), selection.previewOptions(null, null))
        assertEquals(emptyMap<String, ConfigValue>(), selection.copy(agentId = "other").preview())
        fun picked(model: String) = selection.copy(options = listOf(RoutineOption("model", ConfigValue.Text(model))))
        assertEquals(ConfigValue.Text("high"), picked("special").preview()["thought_level"])
        assertEquals(null, picked("different").preview()["thought_level"])
        val explicit = selection.copy(options = listOf(RoutineOption("effort", ConfigValue.Text("medium"))))
        assertEquals(ConfigValue.Text("medium"), explicit.preview()["effort"])
        assertEquals(null, explicit.preview()["thought_level"])
    }
}
