package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.serialization.decodeFromString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class SessionActivityTest {
    @Test fun summaryDecodesCurrentToolAndAcceptsOlderHosts() {
        val fields = """"id":"s","agentId":"a","projectPath":"/p","status":"running""""
        val session = YuyuJson.decodeFromString<SessionSummary>(
            """{$fields,"activity":{"entryId":"e","toolKind":"edit","title":"Editing","detail":"Main.kt","startedAt":1234}}""",
        )
        assertEquals(SessionActivity("e", ToolEntry.Kind.EDIT, "Editing", "Main.kt", 1234.0), session.activity)
        assertNull(YuyuJson.decodeFromString<SessionSummary>("{$fields}").activity)
        assertNull(YuyuJson.decodeFromString<SessionSummary>("""{$fields,"activity":null}""").activity)
    }
}
