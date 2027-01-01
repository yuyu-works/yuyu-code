package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.WorkflowStepBar
import com.anzhiyu.yuyucode.kit.model.WorkflowStepTrayKind
import com.anzhiyu.yuyucode.kit.model.TaskView
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Both buttons share the same in-flight read and write guard. */
class WorkflowStepActions {
    private val sending = MutableStateFlow(false)
    val busy = sending.asStateFlow()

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
            val fresh = client.task(taskId)
            currentCoroutineContext().ensureActive()
            if (!canSend()) return null
            if (!shown.matches(fresh)) return fresh.takeIf { it.id == taskId }
            return if (stop) stopWorkflow(taskId) else client.retryStep(taskId, shown.tray.stepId, note = null)
        } finally {
            sending.value = false
        }
    }
}
