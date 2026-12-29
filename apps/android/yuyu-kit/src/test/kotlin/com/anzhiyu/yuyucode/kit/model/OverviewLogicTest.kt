package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class OverviewLogicTest {
    @Test
    fun taskSummaryDecodingCompatibility() {
        val modern = ModelJson.decodeFromString<TaskSummary>(
            """{
              "id":"task","projectPath":"/repo","title":"Build","workflowId":"wf","workflowName":"Multi-surface",
              "workflowShortName":"Multi","status":"running","sendBackLimit":4,
              "steps":[
                {"id":"rule","name":"Rules","displayName":"Define rules","mode":"review","state":"done","startedAt":1000},
                {"id":"web","name":"Web","state":"needs_you","startedAt":1500,"roundStartedAt":1800}
              ],
              "edges":[
                {"from":"rule","outcome":"Done","to":["web"],"taken":1},
                {"from":"web","outcome":"Changes needed","label":"Retry","to":["rule"],"back":true,"taken":1,"limit":4}
              ]
            }""",
        )
        assertEquals("Multi", modern.shownWorkflowName)
        assertEquals("Define rules", modern.steps.first().shownName)
        assertEquals("review", modern.steps.first().mode)
        assertEquals(1000.0, modern.steps.first().effectiveRoundStartedAt)
        assertEquals(1800.0, modern.steps.last().effectiveRoundStartedAt)
        assertEquals(4, modern.sendBackLimit)
        assertEquals(2, modern.edges?.size)
        val back = requireNotNull(modern.edges).last()
        assertTrue(back.isBack)
        assertEquals(1, back.takenCount)
        assertEquals("Retry", back.shownLabel)
        val legacy = ModelJson.decodeFromString<TaskSummary>(
            """{"id":"t","projectPath":"/repo","title":"Build","workflowId":"wf","workflowName":"Test",
                "steps":[{"id":"build","name":"Build","startedAt":1500}]}""",
        )
        assertNull(legacy.edges)
        assertNull(legacy.sendBackLimit)
        assertEquals("Test", legacy.shownWorkflowName)
        assertEquals("Build", legacy.steps.single().shownName)
        assertEquals(1500.0, legacy.steps.single().effectiveRoundStartedAt)
    }

    @Test
    fun sessionAutoArchivedDecoding() {
        val summary = ModelJson.decodeFromString<SessionSummary>(
            """{"id":"s","agentId":"codex","projectPath":"/repo","status":"ready","archivedAt":250,
                "autoArchived":{"at":250,"inboxItemId":"in-1"}}""",
        )
        assertEquals(250.0, summary.autoArchived?.at)
        assertEquals("in-1", summary.autoArchived?.inboxItemId)
    }
}
