package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.kit.client.WorkflowStepActionTimeoutException
import com.anzhiyu.yuyucode.kit.client.WorkflowStepActions
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.WorkflowStepBar
import com.anzhiyu.yuyucode.kit.model.WorkflowStepTrayKind
import com.anzhiyu.yuyucode.kit.model.resolveWorkflowStepBar
import kotlinx.coroutines.launch

@Composable
internal fun WorkflowStepControls(
    app: AppModel,
    host: HostModel,
    session: SessionModel,
    shown: WorkflowStepBar,
    epoch: Long,
    continuing: Boolean,
    currentView: () -> TaskView?,
    onUpdate: (TaskView) -> Unit,
) {
    val tray = shown.tray
    val scope = rememberCoroutineScope()
    val actions = remember(host, epoch, tray.taskId) { WorkflowStepActions() }
    val sending by actions.busy.collectAsState()
    val stopping by host.stoppingWorkflows.collectAsState()
    val hostState = key(host) { host.state.collectAsState().value }
    val sessionState = key(session) { session.state.collectAsState().value }
    val remoteStep = shown.hostId != shown.taskHostId
    val hosts by app.state.collectSliceAsState { it.hosts }
    val sessionHost = remember(hosts, shown.hostId, remoteStep, host) {
        if (remoteStep) hosts.firstOrNull { it.id == shown.hostId } else host
    }
    val sessionHostState = if (remoteStep && sessionHost != null) {
        key(sessionHost) { sessionHost.state.collectAsState().value }
    } else {
        null
    }
    val taskHostOnline = hostState.linkVisual == HostLinkVisual.Online
    val sessionHostOnline = if (remoteStep) {
        sessionHostState?.linkVisual == HostLinkVisual.Online
    } else {
        taskHostOnline
    }
    val currentTask = hostState.tasks.singleOrNull { it.id == tray.taskId }
    val projectArchived = currentTask != null &&
        hostState.projects.firstOrNull { it.path == currentTask.projectPath }?.archivedAt != null
    val canKeepGoing = !projectArchived && (
        !remoteStep || (sessionHostOnline && sessionState.isThreadLive && !sessionState.isRunning)
    )
    val busy = sending || continuing || tray.taskId in stopping
    var confirming by remember(shown, epoch) { mutableStateOf(false) }

    fun current(stop: Boolean): Boolean {
        val computer = host.state.value
        val thread = session.state.value
        val sessionComputerHost = app.hostById(shown.hostId) ?: return false
        val sessionComputer = sessionComputerHost.state.value
        if (session.ref != SessionRef(shown.hostId, shown.sessionId) || computer.onlineEpoch != epoch ||
            app.hostById(shown.taskHostId) !== host || app.lock.locked.value ||
            sessionComputer.isSessionArchived(shown.sessionId) || thread.summary?.archivedAt != null ||
            tray.taskId in host.stoppingWorkflows.value
        ) return false
        val task = computer.tasks.singleOrNull { it.id == tray.taskId } ?: return false
        if (!stop) {
            if (computer.projects.firstOrNull { it.path == task.projectPath }?.archivedAt != null) return false
            if (shown.hostId != shown.taskHostId &&
                (!sessionComputerHost.isOnline || !thread.isThreadLive || thread.isRunning)
            ) return false
        }
        val ref = thread.summary?.task ?: sessionComputerHost.sessionSummary(shown.sessionId)?.task
        val now = resolveWorkflowStepBar(
            task, host.id, shown.hostId, shown.sessionId, ref, currentView(), isTurnRunning = thread.isRunning,
        ) ?: return false
        return shown.sameTarget(now) && now.tray.originSessionId == tray.originSessionId
    }

    fun submit(stop: Boolean) {
        if (busy || !current(stop)) return
        scope.launch {
            runCatchingActive {
                val next = actions.send(
                    host.client, shown, stop, canSend = { current(stop) },
                    verify = { host.answers.verifyAllow(allows = true) },
                    stopWorkflow = host::stopWorkflow,
                ) ?: return@runCatchingActive
                if (host.state.value.onlineEpoch != epoch || app.hostById(shown.taskHostId) !== host) return@runCatchingActive
                onUpdate(next)
                host.refreshAll()
            }.onFailure { error ->
                val message = if (error is WorkflowStepActionTimeoutException) {
                    val name = host.state.value.name.trim()
                    if (name.isNotEmpty()) {
                        YuyuStrings.tf("%@ didn't answer in time. Try again in a moment.", name)
                    } else {
                        YuyuStrings.t("The computer didn't answer in time. Try again in a moment.")
                    }
                } else {
                    error.message ?: YuyuStrings.t("Something went wrong")
                }
                app.showToast(message)
            }
        }
    }

    WorkflowStepHeldBar(
        tray = tray,
        isOnline = taskHostOnline,
        busy = busy,
        onKeepGoing = { submit(stop = false) },
        onStopWorkflow = {
            if (tray.kind == WorkflowStepTrayKind.HELD_TALKING) confirming = true else submit(stop = true)
        },
        onBackToOrigin = {},
        canKeepGoing = canKeepGoing,
    )
    if (confirming && !busy) {
        StopWorkflowConfirmDialog(
            taskTitle = tray.taskTitle,
            activeStepName = tray.stepName,
            onDismiss = { confirming = false },
            onConfirm = {
                confirming = false
                submit(stop = true)
            },
        )
    }
}
