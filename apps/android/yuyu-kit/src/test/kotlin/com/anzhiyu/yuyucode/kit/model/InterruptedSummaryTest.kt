package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class InterruptedSummaryTest {
    private fun summary(id: String, marker: String = "") = """
        {"id":"$id","agentId":"codex","projectPath":"/project","scratch":false,"title":null,
         "status":"closed","attention":"none","permissionCount":0,"createdAt":1,"updatedAt":2,
         "parentId":null,"origin":"user","routine":null,"description":null,"missing":false,
         "branch":null,"pr":null,"cache":null,"model":null,"pinnedAt":null,"archivedAt":null,
         "acpSessionId":null$marker}
    """.trimIndent()

    @Test
    fun interruptedSessionKeepsItsNeighbors() = runTest {
        val paused = summary("paused", ""","interrupted":{"at":2,"reason":"restart"}""")
        val rows = """[${summary("other")},$paused]"""
        val client = HostClient(FixtureChannel { _, _ ->
            ModelJson.parseToJsonElement("""{"revision":2,"full":true,"changed":$rows,"removed":[]}""")
        })
        val sessions = client.sessionsDelta(since = 0).changed
        assertEquals(listOf("other", "paused"), sessions.map { it.id })
        assertEquals(listOf(null, true), sessions.map { it.interrupted })
    }

    @Test
    fun summaryEventKeepsInterruption() {
        val paused = summary("paused", ""","interrupted":{"at":2,"reason":"crash","waitingForUser":true}""")
        val json = ModelJson.parseToJsonElement("""{"type":"session.summary","summary":$paused}""")
        val event = HostEventMessage.fromJson(json) as HostEventMessage.SessionSummaryUpdated
        assertEquals(true, event.summary.interrupted)
    }

    @Test
    fun cachedFlagsAndClearedMarkers() {
        for (flag in listOf(true, false, null)) {
            val raw = summary("cached", ""","interrupted":$flag""")
            assertEquals(flag, ModelJson.decodeFromString<SessionSummary>(raw).interrupted)
        }
    }
}
