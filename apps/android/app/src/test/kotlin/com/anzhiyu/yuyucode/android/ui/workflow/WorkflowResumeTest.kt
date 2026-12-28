package com.anzhiyu.yuyucode.android.ui.workflow

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.RoundState
import com.anzhiyu.yuyucode.kit.model.RoundView
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowHostCapabilities
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class WorkflowResumeTest {
    private fun run(status: TaskStatus) = TaskSummary(
        id = "run-1", projectPath = "/work/app", title = "Ship it", workflowId = "wf-1", workflowName = "Feature flow",
        status = status, steps = listOf(TaskStepSummary(id = "build", name = "Build", state = StepState.NOT_REACHED, rounds = 1)),
        createdAt = 1_000.0, updatedAt = 2_000.0,
    )

    private fun view(status: TaskStatus) = TaskView(
        summary = run(status), text = "Ship it", pace = Pace.BALANCED,
        workflow = Workflow(name = "Feature flow", steps = listOf(WorkflowStep(id = "build", name = "Build"))), workflowHash = "hash",
        rounds = listOf(RoundView(id = "r-1", stepId = "build", n = 1, state = RoundState.STOPPED, startedAt = 1_000.0)),
    )

    private fun computer(version: String?, missing: Set<String> = emptySet()) =
        HostUiState(id = "mac", name = "Mac", version = version, unsupportedTaskMethods = missing)

    @Test
    fun `only a stopped workflow can go on, where its computer knows how`() {
        val stopped = run(TaskStatus.CANCELLED)
        val seen = view(TaskStatus.CANCELLED)
        assertEquals("build", stopped.resumesAt(seen, computer("0.2.17"))?.stepId)

        assertNull(stopped.resumesAt(null, computer("0.2.17")), "not read yet")
        assertNull(stopped.resumesAt(view(TaskStatus.RUNNING), computer("0.2.17")), "went on meanwhile")
        assertNull(run(TaskStatus.DROPPED).resumesAt(view(TaskStatus.DROPPED), computer("0.2.17")), "ended by itself")
        assertNull(stopped.resumesAt(seen, computer("0.0.99")), "too old")
        val refused = computer("0.2.17", setOf(WorkflowHostCapabilities.METHOD_RETRIGGER_STEP))
        assertNull(stopped.resumesAt(seen, refused), "said that it cannot")
    }
}
