package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.serialization.decodeFromString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotWorkVisibilityTest {
    private fun work(visibility: String? = null, scratch: Boolean = false): SessionSummary {
        val field = visibility?.let { ",\"visibility\":\"$it\"" }.orEmpty()
        return YuyuJson.decodeFromString(
            """{"id":"work","agentId":"a","projectPath":"/p","status":"ready","origin":"bot_work",
               "scratch":$scratch,"bot":{"botId":"owner"$field}}""",
        )
    }

    private val owner = YuyuJson.decodeFromString<BotView>(
        """{"id":"owner","name":"Owner","showWorkInProjects":true}""",
    )

    @Test fun explicitProjectOverridesBotDefault() {
        assertTrue(work("project").isBotWorkListedInProject(owner.copy(showWorkInProjects = false)))
    }

    @Test fun privateAndUnknownOverrideOptIn() {
        assertFalse(work("bot_private").isBotWorkListedInProject(owner))
        val unknown = work("later")
        assertEquals(BotWorkVisibility.BOT_PRIVATE, unknown.bot?.visibility)
        assertFalse(unknown.isBotWorkListedInProject(owner))
    }

    @Test fun missingVisibilityUsesOwnerOptIn() {
        assertTrue(work().isBotWorkListedInProject(owner))
    }

    @Test fun missingVisibilityIsPrivateUnlessEnabled() {
        assertFalse(work().isBotWorkListedInProject(owner.copy(showWorkInProjects = false)))
        assertFalse(work().isBotWorkListedInProject(owner.copy(showWorkInProjects = null)))
        assertFalse(work().isBotWorkListedInProject(null))
    }

    @Test fun scratchNeverEntersAProject() {
        assertFalse(work("project", scratch = true).isBotWorkListedInProject(owner))
        assertFalse(work(scratch = true).isBotWorkListedInProject(owner))
    }
}
