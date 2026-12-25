package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.answerStep
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.remote.loadTestResourceJson

class WorkflowOutcomeLocalizationTest {

    @Test
    fun `decodes locales outcomes and falls back to raw outcome name`() {
        val rawJson = """
            {
              "format": 1,
              "name": "Frontend + Backend",
              "description": "Split and verify.",
              "locales": {
                "zh-CN": {
                  "name": "前端 + 后端",
                  "steps": {
                    "integration": "集成测试",
                    "review": "代码审查"
                  },
                  "outcomes": {
                    "integration": {
                      "Done": "完成",
                      "Frontend problem": "前端有问题",
                      "Blank": ""
                    },
                    "review": {
                      "Changes needed": "需要修改"
                    }
                  }
                }
              },
              "sendBackLimit": 3,
              "steps": [
                {
                  "id": "integration",
                  "name": "Integration test",
                  "outcomes": [
                    { "name": "Done", "to": ["review"] },
                    { "name": "Frontend problem", "to": ["integration"], "limit": 2 },
                    { "name": "Backend problem", "to": ["integration"], "limit": 2 }
                  ]
                },
                {
                  "id": "review",
                  "name": "Code review",
                  "outcomes": [
                    { "name": "Approved", "end": "done" },
                    { "name": "Changes needed", "to": ["integration"], "limit": 2 }
                  ]
                }
              ]
            }
        """.trimIndent()

        val workflow = YuyuJson.decodeFromString<Workflow>(rawJson)
        assertEquals("完成", workflow.outcomeName("integration", "Done", "zh-CN"))
        assertEquals("前端有问题", workflow.outcomeName("integration", "Frontend problem", "zh-CN"))
        assertEquals("需要修改", workflow.outcomeName("review", "Changes needed", "zh-CN"))

        // Missing outcome, missing step, missing language, null locale and blank translation fall back to raw.
        assertEquals("Backend problem", workflow.outcomeName("integration", "Backend problem", "zh-CN"))
        assertEquals("Done", workflow.outcomeName("missing", "Done", "zh-CN"))
        assertEquals("Done", workflow.outcomeName("integration", "Done", "fr"))
        assertEquals("Done", workflow.outcomeName("integration", "Done", null))
        assertEquals("Blank", workflow.outcomeName("integration", "Blank", "zh-CN"))

        // Stored outcomes and flowchart edges keep raw names for keys and comparisons.
        assertEquals(
            listOf("Done", "Frontend problem", "Backend problem"),
            workflow.steps[0].outcomes.map { it.name },
        )
        val chart = workflow.toFlowchart(locale = "zh-CN")
        assertEquals(
            listOf("Done", "Frontend problem", "Backend problem", "Approved", "Changes needed"),
            chart.edges.map { it.outcome },
        )
    }

    @Test
    fun `answerStep sends raw outcome name to host even when localized`() = runTest {
        val workflow = Workflow(
            name = "Decide flow",
            locales = mapOf(
                "zh-CN" to WorkflowLocale(
                    outcomes = mapOf("decide" to mapOf("Fix them now" to "现在修复")),
                ),
            ),
            steps = listOf(
                WorkflowStep(
                    id = "decide",
                    name = "Decide",
                    by = StepBy.YOU,
                    handIn = HandIn.OUTCOME,
                    outcomes = listOf(WorkflowOutcome(name = "Fix them now", end = TaskEnd.DONE)),
                ),
            ),
        )
        val rawOutcome = workflow.steps.single().outcomes.single().name
        assertEquals("现在修复", workflow.outcomeName("decide", rawOutcome, "zh-CN"))

        val taskFixture = loadTestResourceJson("workflow-fixtures.json").getValue("task")
        val channel = FixtureChannel().respond("tasks.answer", taskFixture)
        HostClient(channel).answerStep(
            taskId = "t-1",
            roundId = "r-1",
            outcome = rawOutcome,
            note = null,
        )

        val recorded = channel.lastRequest
        assertNotNull(recorded)
        assertEquals("tasks.answer", recorded!!.method)
        assertEquals(JsonPrimitive("Fix them now"), recorded.params["outcome"])
    }
}
