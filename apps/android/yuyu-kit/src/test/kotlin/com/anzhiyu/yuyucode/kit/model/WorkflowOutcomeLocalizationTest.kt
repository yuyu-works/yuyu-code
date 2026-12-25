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

    @Test
    fun `resolves locale keys like desktop fallback order`() {
        fun buildWorkflow(locales: Map<String, WorkflowLocale>): Workflow = Workflow(
            name = "Own Flow",
            description = "Own description.",
            locales = locales,
            steps = listOf(
                WorkflowStep(
                    id = "check",
                    name = "Own Step",
                    outcomes = listOf(WorkflowOutcome(name = "Own Outcome", end = TaskEnd.DONE)),
                ),
            ),
        )

        // Matches zh, zh-Hans, zh_CN, and mixed-case tags for workflow, step and outcome names.
        for ((key, prefix) in listOf(
            "zh" to "通用",
            "zh-Hans" to "简体",
            "zh_CN" to "下划线",
            "ZH_cn" to "大小写",
        )) {
            val flow = buildWorkflow(
                mapOf(
                    key to WorkflowLocale(
                        name = "${prefix}流",
                        steps = mapOf("check" to "${prefix}步"),
                        outcomes = mapOf("check" to mapOf("Own Outcome" to "${prefix}结果")),
                    ),
                ),
            )
            assertEquals("${prefix}流", flow.text("zh-CN").first)
            assertEquals("${prefix}步", flow.stepName("check", "zh-CN"))
            assertEquals("${prefix}结果", flow.outcomeName("check", "Own Outcome", "zh-CN"))
        }

        // Traditional Chinese (zh-TW / zh-Hant) never outranks Simplified Chinese for zh-CN.
        for (simplifiedKey in listOf("zh", "zh-Hans", "zh_CN", "zh-SG")) {
            val flow = buildWorkflow(
                mapOf(
                    "zh-TW" to WorkflowLocale(
                        name = "繁體流",
                        steps = mapOf("check" to "繁體步"),
                        outcomes = mapOf("check" to mapOf("Own Outcome" to "繁體結果")),
                    ),
                    "zh-Hant" to WorkflowLocale(
                        name = "繁體字流",
                        steps = mapOf("check" to "繁體字步"),
                        outcomes = mapOf("check" to mapOf("Own Outcome" to "繁體字結果")),
                    ),
                    simplifiedKey to WorkflowLocale(
                        name = "简体流",
                        steps = mapOf("check" to "简体步"),
                        outcomes = mapOf("check" to mapOf("Own Outcome" to "简体结果")),
                    ),
                ),
            )
            assertEquals("简体流", flow.text("zh-CN").first)
            assertEquals("简体步", flow.stepName("check", "zh-CN"))
            assertEquals("简体结果", flow.outcomeName("check", "Own Outcome", "zh-CN"))
        }

        // Without Chinese, falls back to English.
        val englishOnly = buildWorkflow(
            mapOf(
                "fr" to WorkflowLocale(
                    name = "Flux FR",
                    steps = mapOf("check" to "Étape FR"),
                    outcomes = mapOf("check" to mapOf("Own Outcome" to "Résultat FR")),
                ),
                "en" to WorkflowLocale(
                    name = "English Flow",
                    steps = mapOf("check" to "English Step"),
                    outcomes = mapOf("check" to mapOf("Own Outcome" to "English Outcome")),
                ),
            ),
        )
        assertEquals("English Flow", englishOnly.text("zh-CN").first)
        assertEquals("English Step", englishOnly.stepName("check", "zh-CN"))
        assertEquals("English Outcome", englishOnly.outcomeName("check", "Own Outcome", "zh-CN"))

        // Without Chinese or English, falls back to the workflow's own names.
        val frenchOnly = buildWorkflow(
            mapOf(
                "fr" to WorkflowLocale(
                    name = "Flux FR",
                    steps = mapOf("check" to "Étape FR"),
                    outcomes = mapOf("check" to mapOf("Own Outcome" to "Résultat FR")),
                ),
            ),
        )
        assertEquals("Own Flow", frenchOnly.text("zh-CN").first)
        assertEquals("Own Step", frenchOnly.stepName("check", "zh-CN"))
        assertEquals("Own Outcome", frenchOnly.outcomeName("check", "Own Outcome", "zh-CN"))
    }
}
