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
              {"sessionId":"s","entryId":"one","body":"first\nsecond"},
              {"sessionId":"s","entryId":"two","body":"first","bodyIncomplete":true},
              {"sessionId":"s","entryId":"old"}
            ]""",
        )
        val rows = proposals.map { ModelJson.encodeToJsonElement(it).jsonObject }
        assertEquals("first\nsecond", rows[0]["body"]?.jsonPrimitive?.content)
        assertEquals("true", rows[1]["bodyIncomplete"]?.jsonPrimitive?.content)
        assertNull(rows[2]["body"])
        assertEquals(listOf("first\nsecond", null, null), proposals.map { it.reviewBody })
    }
}
