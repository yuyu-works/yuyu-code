package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.WorkflowStepBar
import com.anzhiyu.yuyucode.kit.model.WorkflowStepTrayKind
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withTimeoutOrNull

/** Raised when the task-managing computer does not answer within the step action time limit. */
class WorkflowStepActionTimeoutException : Exception()

/** Both buttons share the same in-flight read and write guard. */
class WorkflowStepActions(
    private val timeoutMs: Long = DEFAULT_TIMEOUT_MS,
) {
    private val sending = MutableStateFlow(false)
    val busy = sending.asStateFlow()

    private class Done(val view: TaskView?)

    suspend fun send(
        client: HostClient,
        shown: WorkflowStepBar,
        stop: Boolean,
        canSend: () -> Boolean,
        verify: suspend () -> Boolean,
        stopWorkflow: suspend (String) -> TaskView?,
    ): TaskView? {
        if (shown.tray.kind == WorkflowStepTrayKind.WORKFLOW_STOPPED || !sending.compareAndSet(false, true)) return null
        try {
            if (!canSend() || (!stop && !verify()) || !canSend()) return null
            val taskId = shown.tray.taskId
            val done = withTimeoutOrNull(timeoutMs) {
                val fresh = client.task(taskId)
                currentCoroutineContext().ensureActive()
                if (!canSend()) return@withTimeoutOrNull Done(null)
                if (!shown.matches(fresh)) return@withTimeoutOrNull Done(fresh.takeIf { it.id == taskId })
                Done(if (stop) stopWorkflow(taskId) else client.retryStep(taskId, shown.tray.stepId, note = null))
            } ?: throw WorkflowStepActionTimeoutException()
            return done.view
        } finally {
            sending.value = false
        }
    }

    companion object {
        const val DEFAULT_TIMEOUT_MS: Long = 15_000L
    }
}
