package com.anzhiyu.yuyucode.android.ui.session

import android.app.Application
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.model.HeldByUser
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.WorkflowStepTrayKind
import com.anzhiyu.yuyucode.kit.model.WorkflowStepTrayState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WorkflowStopComponentsTest {

    @Test
    fun canKeepGoingFalseDisablesOnlyKeepGoingAndLeavesStopWorkflowClickable() {
        for (kind in listOf(WorkflowStepTrayKind.HELD_STOPPED, WorkflowStepTrayKind.HELD_TALKING)) {
            for (widthDp in listOf(640, 320)) {
                var stopClicks = 0
                val tray = WorkflowStepTrayState(
                    taskId = "task-1",
                    taskTitle = "Ship release",
                    stepId = "review",
                    stepName = "Review",
                    kind = kind,
                    originSessionId = "origin-1",
                )
                LargeTextAndNarrowLayoutTest().withScene(widthDp, 891, 1f, content = {
                    WorkflowStepHeldBar(
                        tray = tray,
                        isOnline = true,
                        busy = false,
                        onKeepGoing = {},
                        onStopWorkflow = { stopClicks += 1 },
                        onBackToOrigin = {},
                        canKeepGoing = false,
                    )
                }) {
                    val keepGoing = clickableAncestor(findTextNode(YuyuStrings.t("Keep going")).first)
                    val stopWorkflow = clickableAncestor(findTextNode(YuyuStrings.t("Stop workflow")).first)
                    assertNotNull("$kind width=$widthDp Keep going should be disabled", keepGoing.config.getOrNull(SemanticsProperties.Disabled))
                    assertNull("$kind width=$widthDp Stop workflow should stay enabled", stopWorkflow.config.getOrNull(SemanticsProperties.Disabled))
                    assertTrue(stopWorkflow.config[SemanticsActions.OnClick].action!!.invoke())
                }
                assertEquals("$kind width=$widthDp Stop workflow click", 1, stopClicks)
            }
        }
    }

    @Test
    fun originWorkflowStatusRowUsesShownNameInStoppedHeldAndRunningStates() {
        fun task(status: TaskStatus, steps: List<TaskStepSummary>) = TaskSummary(
            id = "task-1",
            projectPath = "/work/app",
            title = "Ship release",
            workflowId = "wf-1",
            workflowName = "Release",
            status = status,
            steps = steps,
            createdAt = 1_000.0,
            updatedAt = 2_000.0,
        )

        val stoppedTask = task(
            status = TaskStatus.CANCELLED,
            steps = listOf(
                TaskStepSummary(id = "step-a", name = "raw_a", displayName = "Design review", state = StepState.DONE),
                TaskStepSummary(id = "step-b", name = "", displayName = "   ", state = StepState.DONE),
            ),
        )
        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
            OriginWorkflowStatusRow(task = stoppedTask, isOnline = true, onOpenWorkflow = {}, onStopWorkflow = {}, onViewChanges = {})
        }) {
            val expected = YuyuStrings.tf(
                "Finished %@ (workflow)",
                formatWorkflowStepNameList(listOf("Design review", "step-b")),
            )
            assertTrue("Expected stopped row text '$expected'", hasText(expected))
        }

        val heldTask = task(
            status = TaskStatus.RUNNING,
            steps = listOf(
                TaskStepSummary(
                    id = "review",
                    name = "raw_review",
                    displayName = "Code review",
                    state = StepState.WAITING,
                    heldByUser = HeldByUser.STOPPED,
                ),
            ),
        )
        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
            OriginWorkflowStatusRow(task = heldTask, isOnline = true, onOpenWorkflow = {}, onStopWorkflow = {}, onViewChanges = {})
        }) {
            val expected = YuyuStrings.tf("Step %1\$lld, “%2\$@”, has stopped", 1, "Code review")
            assertTrue("Expected held row text '$expected'", hasText(expected))
        }

        val runningTask = task(
            status = TaskStatus.RUNNING,
            steps = listOf(
                TaskStepSummary(
                    id = "deploy",
                    name = "raw_deploy",
                    displayName = "Deploy build",
                    state = StepState.RUNNING,
                ),
            ),
        )
        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
            OriginWorkflowStatusRow(task = runningTask, isOnline = true, onOpenWorkflow = {}, onStopWorkflow = {}, onViewChanges = {})
        }) {
            val expected = YuyuStrings.tf("On step %1\$lld of %2\$lld: %3\$@", 1, 1, "Deploy build")
            assertTrue("Expected running row text '$expected'", hasText(expected))
        }
    }
}
