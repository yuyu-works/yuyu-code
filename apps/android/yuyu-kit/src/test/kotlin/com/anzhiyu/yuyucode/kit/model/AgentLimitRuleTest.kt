package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class AgentLimitRuleTest {
    @Test
    fun followingAndAnExplicitEqualValueAreDifferentAndResetOnlyClearsOneAgent() {
        val following = decodeHostSettings(Json.parseToJsonElement("""{"atLimit":{},"general":{"continueAfterLimit":true}}"""))
        assertFalse(following.limitPolicy.hasRule("a"))
        assertTrue(following.limitPolicy.continuesAfterReset("a"))
        assertEquals(
            Json.parseToJsonElement("""{"atLimit":{"a":{"mode":"wait"}}}"""),
            following.limitPatch("a", true)?.json,
        )
        val fixed = decodeHostSettings(Json.parseToJsonElement(
            """{"atLimit":{"a":{"mode":"wait"},"b":{"mode":"stop"}},"general":{"continueAfterLimit":true}}""",
        ))
        assertTrue(fixed.limitPolicy.hasRule("a"))
        assertFalse(following.limitPolicy.matches(fixed.limitPolicy, "a"))
        assertTrue(following.limitPolicy.matches(fixed.limitPolicy, "other"))
        assertEquals(Json.parseToJsonElement("""{"atLimit":{"a":null}}"""), fixed.limitPatch("a", null)?.json)
        assertNull(fixed.limitPatch(null, null))
    }

    @Test
    fun absentAndEmptyTablesDifferAndAgentRulesOverrideTheComputerDefault() {
        val old = decodeHostSettings(Json.parseToJsonElement("{}"))
        assertNull(old.atLimit)
        assertNull(old.limitPatch("a", true))
        val fresh = decodeHostSettings(Json.parseToJsonElement("""{"atLimit":{},"general":{"continueAfterLimit":false}}"""))
        assertFalse(fresh.limitPolicy.continuesAfterReset("a"))
        assertNotNull(fresh.limitPatch("a", true))
        val settings = decodeHostSettings(Json.parseToJsonElement(
            """{"atLimit":{"a":{"mode":"stop","extra":[1]},"b":{"mode":"wait"}}}""",
        ))
        assertFalse(settings.limitPolicy.continuesAfterReset("a"))
        assertTrue(settings.limitPolicy.continuesAfterReset("b"))
        assertTrue(settings.limitPolicy.continuesAfterReset("other"))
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
