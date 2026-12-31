package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.matchesWorkflowStop
import com.anzhiyu.yuyucode.kit.model.resolveActiveWorkflowStepName

private class WorkflowStop(
    val host: HostModel,
    val task: TaskSummary,
    val epoch: Long,
    val lockGeneration: Long,
) {
    fun isCurrent(app: AppModel): Boolean {
        val state = host.state.value
        return app.hostById(host.id) === host && host.isOnline && state.onlineEpoch == epoch &&
            !app.lock.locked.value && app.lock.lockGeneration.value == lockGeneration &&
            state.tasks.any { it.matchesWorkflowStop(task) }
    }

    suspend fun confirm(app: AppModel) {
        if (!isCurrent(app)) return
        runCatchingActive {
            val live = host.client.task(task.id)
            if (!isCurrent(app) || !live.summary.matchesWorkflowStop(task)) {
                host.scheduleRefresh()
                return@runCatchingActive null
            }
            host.stopWorkflow(task.id)
        }.onSuccess { stopped ->
            if (stopped != null) {
                host.scheduleRefresh()
                app.showToast(YuyuStrings.t("Workflow stopped"))
            }
        }.onFailure { err ->
            if (isCurrent(app)) app.showToast(err.message ?: YuyuStrings.t("Something went wrong"))
        }
    }
}

@Composable
internal fun rememberWorkflowStop(app: AppModel, owner: HostModel? = null): (HostModel, TaskSummary) -> Unit {
    var pending by remember(app, owner) { mutableStateOf<WorkflowStop?>(null) }
    val scope = rememberCoroutineScope()
    pending?.let { stop ->
        val current by stop.host.state.collectAsState()
        val locked by app.lock.locked.collectAsState()
        val generation by app.lock.lockGeneration.collectAsState()
        if (locked || generation != stop.lockGeneration || current.onlineEpoch != stop.epoch ||
            !stop.isCurrent(app)
        ) {
            LaunchedEffect(stop) { if (pending === stop) pending = null }
        } else {
            StopWorkflowConfirmDialog(
                taskTitle = stop.task.title.ifBlank { stop.task.workflowName },
                activeStepName = resolveActiveWorkflowStepName(
                    stop.task, localeKey = if (YuyuStrings.isChinese()) "zh-CN" else "en",
                ),
                onDismiss = { if (pending === stop) pending = null },
                onConfirm = {
                    if (pending === stop) {
                        pending = null
                        scope.launch { stop.confirm(app) }
                    }
                },
            )
        }
    }
    return { host, task ->
        host.state.value.onlineEpoch?.let { epoch ->
            pending = WorkflowStop(host, task, epoch, app.lock.lockGeneration.value).takeIf { it.isCurrent(app) }
        }
    }
}
