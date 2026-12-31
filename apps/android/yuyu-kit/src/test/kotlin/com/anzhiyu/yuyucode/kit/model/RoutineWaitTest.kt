package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RoutineWaitTest {
    private fun decodeRoutine(
        extra: Map<String, JsonElement> = emptyMap(),
        state: String = "on",
        enabled: Boolean = true,
    ): Routine {
        val obj = buildJsonObject {
            put("id", "r")
            put("name", "Once")
            put("prompt", "p")
            put("agentId", "claude-code")
            put(
                "trigger",
                buildJsonObject {
                    put("kind", "schedule")
                    put(
                        "schedule",
                        buildJsonObject {
                            put("kind", "once")
                            put("at", "2026-01-01T09:00")
                        },
                    )
                },
            )
            put("enabled", enabled)
            put("state", state)
            for ((k, v) in extra) put(k, v)
        }
        return YuyuJson.decodeFromJsonElement(obj)
    }

    @Test
    fun `decodes all four wait reasons and round-trips symmetrically`() {
        val cases = listOf(
            "plan_limit" to Routine.Wait.PLAN_LIMIT,
            "overlap" to Routine.Wait.OVERLAP,
            "bot_slots" to Routine.Wait.BOT_SLOTS,
            "bot_daily" to Routine.Wait.BOT_DAILY,
        )
        for ((wireName, wait) in cases) {
            val routine = decodeRoutine(
                extra = mapOf(
                    "waiting" to buildJsonObject {
                        put("for", wireName)
                        put("at", 1)
                    },
                ),
            )
            assertEquals(wait, routine.waiting, wireName)
            assertEquals(wait, routine.owedWait, wireName)
            val encoded = YuyuJson.encodeToJsonElement(wait).jsonObject
            assertEquals(wireName, encoded.getValue("for").jsonPrimitive.content)
            assertEquals(wait, YuyuJson.decodeFromJsonElement<Routine.Wait>(encoded))
        }
    }

    @Test
    fun `tolerates unknown, malformed, missing, and null waiting values without throwing`() {
        assertNull(decodeRoutine().waiting)
        assertNull(decodeRoutine().owedWait)
        assertNull(decodeRoutine(mapOf("waiting" to JsonNull)).waiting)
        assertNull(decodeRoutine(mapOf("waiting" to JsonNull)).owedWait)

        val badValues: List<JsonElement> = listOf(
            buildJsonObject {
                put("for", "something_new")
                put("at", 1)
            },
            buildJsonObject {},
            buildJsonObject { put("for", 3) },
            JsonPrimitive("overlap"),
            JsonPrimitive(42),
            JsonPrimitive(true),
            JsonArray(emptyList()),
        )
        for (value in badValues) {
            val routine = decodeRoutine(extra = mapOf("waiting" to value), state = "paused")
            assertEquals(Routine.Wait.OTHER, routine.waiting, "for $value")
            assertNull(routine.owedWait, "owedWait should be null for $value")
            assertEquals(Routine.Activity.Paused(null), routine.activity)
        }
        val otherEncoded = YuyuJson.encodeToJsonElement(Routine.Wait.OTHER).jsonObject
        assertEquals("", otherEncoded.getValue("for").jsonPrimitive.content)
        assertEquals(Routine.Wait.OTHER, YuyuJson.decodeFromJsonElement<Routine.Wait>(otherEncoded))
    }

    @Test
    fun `disabled routine does not owe a waiting run`() {
        val disabled = decodeRoutine(
            extra = mapOf(
                "waiting" to buildJsonObject {
                    put("for", "overlap")
                    put("at", 1)
                },
            ),
            state = "off",
            enabled = false,
        )
        assertEquals(Routine.Wait.OVERLAP, disabled.waiting)
        assertNull(disabled.owedWait)
    }
}
