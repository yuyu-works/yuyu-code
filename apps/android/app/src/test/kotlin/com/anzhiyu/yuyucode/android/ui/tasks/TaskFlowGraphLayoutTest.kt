package com.anzhiyu.yuyucode.android.ui.tasks

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.ArrowView
import com.anzhiyu.yuyucode.kit.model.HandIn
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.TaskEnd
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowLocale
import com.anzhiyu.yuyucode.kit.model.WorkflowOutcome
import com.anzhiyu.yuyucode.kit.model.WorkflowStep

class TaskFlowGraphLayoutTest {

    private fun frontendBackendTaskView(): TaskView {
        val workflow = Workflow(
            name = "Frontend + Backend",
            locales = mapOf(
                "zh-CN" to WorkflowLocale(
                    name = "前端 + 后端",
                    steps = mapOf(
                        "split" to "拆分",
                        "frontend" to "前端",
                        "backend" to "后端",
                        "integration" to "集成测试",
                        "code-review" to "代码审查",
                        "ship" to "发布",
                    ),
                    outcomes = mapOf(
                        "integration" to mapOf(
                            "Done" to "完成",
                            "Frontend problem" to "前端有问题",
                            "Backend problem" to "后端有问题",
                        ),
                        "code-review" to mapOf(
                            "Done" to "完成",
                            "Changes needed" to "需要修改",
                        ),
                        "ship" to mapOf(
                            "Done" to "完成",
                            "Changes needed" to "需要修改",
                        ),
                    ),
                ),
            ),
            sendBackLimit = 3,
            steps = listOf(
                WorkflowStep(
                    id = "split",
                    name = "Split",
                    outcomes = listOf(WorkflowOutcome(name = "Done", to = listOf("frontend", "backend"))),
                ),
                WorkflowStep(
                    id = "frontend",
                    name = "Frontend",
                    outcomes = listOf(WorkflowOutcome(name = "Done", to = listOf("integration"))),
                ),
                WorkflowStep(
                    id = "backend",
                    name = "Backend",
                    outcomes = listOf(WorkflowOutcome(name = "Done", to = listOf("integration"))),
                ),
                WorkflowStep(
                    id = "integration",
                    name = "Integration test",
                    handIn = HandIn.OUTCOME,
                    outcomes = listOf(
                        WorkflowOutcome(name = "Done", to = listOf("code-review")),
                        WorkflowOutcome(name = "Frontend problem", to = listOf("frontend"), limit = 2),
                        WorkflowOutcome(name = "Backend problem", to = listOf("backend"), limit = 2),
                    ),
                ),
                WorkflowStep(
                    id = "code-review",
                    name = "Code review",
                    handIn = HandIn.OUTCOME,
                    outcomes = listOf(
                        WorkflowOutcome(name = "Done", to = listOf("ship")),
                        WorkflowOutcome(name = "Changes needed", to = listOf("split"), limit = 3),
                    ),
                ),
                WorkflowStep(
                    id = "ship",
                    name = "Ship",
                    handIn = HandIn.OUTCOME,
                    outcomes = listOf(
                        WorkflowOutcome(name = "Done", end = TaskEnd.DONE),
                        WorkflowOutcome(name = "Changes needed", to = listOf("split"), limit = 2),
                    ),
                ),
            ),
        )
        return TaskView(
            summary = TaskSummary(
                id = "t-fb",
                projectPath = "/repo",
                title = "Feature",
                workflowId = "frontend-backend",
                workflowName = "Frontend + Backend",
                status = TaskStatus.RUNNING,
            ),
            text = "Build both sides.",
            pace = Pace.BALANCED,
            workflow = workflow,
            workflowHash = "hash",
            arrows = listOf(
                ArrowView(
                    from = "code-review",
                    outcome = "Changes needed",
                    to = listOf("split"),
                    back = true,
                    taken = 1,
                    limit = 3,
                ),
            ),
        )
    }

    @Test
    fun `localizes back-arrow labels and keeps same-side labels disjoint and clear of step boxes`() {
        val layout = computeFlowGraphLayout(frontendBackendTaskView(), "zh-CN")
        val backs = layout.edges.filter { it.back }
        assertEquals(4, backs.size)

        // Outcome labels are localized while arrow taken counts still match by raw outcome name.
        assertEquals(
            listOf("前端有问题", "后端有问题", "需要修改 (1/3)", "需要修改"),
            backs.map { it.label },
        )
        assertEquals(1, backs[2].taken)

        val rects = backs.map { it.labelRect() }
        for (i in backs.indices) {
            val edge = backs[i]
            val rect = rects[i]
            assertEquals(FLOW_BACK_LABEL_WIDTH, rect.width)
            // Label stays flush beside its own vertical lane.
            assertEquals(edge.points[1].x + 6f, rect.left, 0.01f)
            // Label stays within the vertical span of its own line.
            val minY = edge.points.minOf { it.y }
            val maxY = edge.points.maxOf { it.y }
            assertTrue(rect.top >= minY - 0.5f, "label top ${rect.top} escaped above $minY")
            assertTrue(rect.bottom <= maxY + 0.5f, "label bottom ${rect.bottom} escaped below $maxY")
            // Never overlaps any step card.
            for (node in layout.nodes) {
                assertFalse(rect.intersects(node.rect()), "label ${edge.label} overlapped node ${node.stepId}")
            }
            // Pairwise disjoint on the right side.
            for (j in i + 1 until backs.size) {
                assertFalse(
                    rect.intersects(rects[j]),
                    "labels ${edge.label} and ${backs[j].label} overlapped",
                )
            }
        }
    }

    @Test
    fun `shortens back-arrow label when multiple self-loops cannot fit without overlapping`() {
        val workflow = Workflow(
            name = "Cramped",
            locales = mapOf(
                "zh-CN" to WorkflowLocale(
                    outcomes = mapOf(
                        "work" to mapOf(
                            "Retry A" to "重试甲",
                            "Retry B" to "重试乙",
                            "Retry C" to "重试丙",
                        ),
                    ),
                ),
            ),
            steps = listOf(
                WorkflowStep(
                    id = "work",
                    name = "Work",
                    handIn = HandIn.OUTCOME,
                    outcomes = listOf(
                        WorkflowOutcome(name = "Retry A", to = listOf("work"), limit = 2),
                        WorkflowOutcome(name = "Retry B", to = listOf("work"), limit = 2),
                        WorkflowOutcome(name = "Retry C", to = listOf("work"), limit = 2),
                        WorkflowOutcome(name = "Done", end = TaskEnd.DONE),
                    ),
                ),
            ),
        )
        val view = TaskView(
            summary = TaskSummary(
                id = "t-cramped",
                projectPath = "/repo",
                title = "Cramped",
                workflowId = "cramped",
                workflowName = "Cramped",
                status = TaskStatus.RUNNING,
            ),
            text = "Loop.",
            pace = Pace.BALANCED,
            workflow = workflow,
            workflowHash = "hash",
            arrows = listOf(
                ArrowView(from = "work", outcome = "Retry A", to = listOf("work"), back = true, taken = 1, limit = 2),
                ArrowView(from = "work", outcome = "Retry B", to = listOf("work"), back = true, taken = 1, limit = 2),
                ArrowView(from = "work", outcome = "Retry C", to = listOf("work"), back = true, taken = 1, limit = 2),
            ),
        )
        val layout = computeFlowGraphLayout(view, "zh-CN")
        val backs = layout.edges.filter { it.back }
        assertEquals(3, backs.size)
        val compacted = backs.filter { it.labelCompact }
        assertTrue(compacted.isNotEmpty())
        assertTrue(compacted.all { !it.label.contains("(1/2)") })
    }
}
