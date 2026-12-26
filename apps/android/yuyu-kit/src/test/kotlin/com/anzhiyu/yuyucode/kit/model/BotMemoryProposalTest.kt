package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class BotMemoryProposalTest {
    @Test
    fun keepsProposalBodyAndCompleteness() {
        val proposals = ModelJson.decodeFromString<List<BotMemoryProposal>>(
            """[
              {"sessionId":"s","entryId":"one","action":"update","targetTitle":"Original","digest":"v1","body":"first\nsecond"},
              {"sessionId":"s","entryId":"two","body":"first","bodyIncomplete":true},
              {"sessionId":"s","entryId":"old"},
              {"sessionId":"s","entryId":"legacy","body":"Old"},
              {"sessionId":"s","entryId":"unknown","action":"update","body":"Partial","digest":"v2"}
            ]""",
        )
        val rows = proposals.map { ModelJson.encodeToJsonElement(it).jsonObject }
        assertEquals("first\nsecond", rows[0]["body"]?.jsonPrimitive?.content)
        assertEquals("true", rows[1]["bodyIncomplete"]?.jsonPrimitive?.content)
        assertEquals("Original", rows[0]["targetTitle"]?.jsonPrimitive?.content)
        assertEquals("update", rows[0]["action"]?.jsonPrimitive?.content)
        assertEquals("v1", rows[0]["digest"]?.jsonPrimitive?.content)
        assertNull(rows[2]["body"])
        assertEquals(listOf("first\nsecond", null, null, null, null), proposals.map { it.reviewBody })
    }
}
