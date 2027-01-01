package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.kit.model.McpSpec
import com.anzhiyu.yuyucode.kit.model.commandLine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class McpEndpointDraftTest {
    @Test
    fun changedServerKeepsTheCommandDraftButRequiresReview() {
        val opened = McpSpec(Json.parseToJsonElement("""{"type":"stdio","command":"old"}"""))
        val latest = McpSpec(Json.parseToJsonElement("""{"type":"stdio","command":"other","cwd":"/new"}"""))
        val draft = McpEndpointDraft(opened, "local --run")
        val pending = requireNotNull(draft.receiving(latest))
        assertEquals("local --run", pending.text)
        assertTrue(pending.needsReview(latest))
        assertNull(pending.specToSave(latest))
        val checked = pending.checked(latest)
        assertFalse(checked.needsReview(latest))
        val saved = requireNotNull(checked.specToSave(latest))
        assertEquals("local --run", saved.commandLine)
        assertEquals(JsonPrimitive("/new"), saved.json.jsonObject["cwd"])
    }
}
