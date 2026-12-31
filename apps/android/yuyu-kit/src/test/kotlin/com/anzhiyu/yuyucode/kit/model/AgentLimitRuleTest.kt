package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class AgentLimitRuleTest {
    @Test
    fun absentAndEmptyTablesDifferAndAgentRulesOverrideTheComputerDefault() {
        val old = decodeHostSettings(Json.parseToJsonElement("{}"))
        assertNull(old.atLimit)
        assertNull(old.limitPatch("a", true))
        val fresh = decodeHostSettings(Json.parseToJsonElement("""{"atLimit":{},"general":{"continueAfterLimit":false}}"""))
        assertFalse(fresh.continuesAfterReset("a"))
        assertNotNull(fresh.limitPatch("a", true))
        val settings = decodeHostSettings(Json.parseToJsonElement(
            """{"atLimit":{"a":{"mode":"stop","extra":[1]},"b":{"mode":"wait"}}}""",
        ))
        assertFalse(settings.continuesAfterReset("a"))
        assertTrue(settings.continuesAfterReset("b"))
        assertTrue(settings.continuesAfterReset("other"))
        assertEquals(
            Json.parseToJsonElement("""{"atLimit":{"a":{"mode":"wait","extra":[1]}}}"""),
            settings.limitPatch("a", true)?.json,
        )
        assertEquals(
            Json.parseToJsonElement("""{"general":{"continueAfterLimit":true}}"""),
            fresh.limitPatch(null, true)?.json,
        )
    }
}
