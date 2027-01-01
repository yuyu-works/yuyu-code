package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.ui.workflow.conversationRoute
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
    onNavigate: (AppRoute) -> Unit,
    onUpdate: (TaskView) -> Unit,
) {
    val tray = shown.tray
    val scope = rememberCoroutineScope()
    val actions = remember(host, epoch, tray.taskId) { WorkflowStepActions() }
    val sending by actions.busy.collectAsState()
    val stopping by host.stoppingWorkflows.collectAsState()
    val busy = sending || continuing || tray.taskId in stopping
    var confirming by remember(shown, epoch) { mutableStateOf(false) }
    val returnToOrigin = LocalReturnToOriginSession.current

    fun current(): Boolean {
        val computer = host.state.value
        val thread = session.state.value
        if (session.ref != SessionRef(shown.hostId, shown.sessionId) || computer.onlineEpoch != epoch ||
            app.hostById(shown.hostId) !== host || app.lock.locked.value ||
            computer.isSessionArchived(shown.sessionId) || thread.summary?.archivedAt != null ||
            tray.taskId in host.stoppingWorkflows.value
        ) return false
        val task = computer.tasks.singleOrNull { it.id == tray.taskId } ?: return false
        val ref = thread.summary?.task ?: host.sessionSummary(shown.sessionId)?.task
        val now = resolveWorkflowStepBar(task, host.id, shown.sessionId, ref, currentView(), isTurnRunning = thread.isRunning)
            ?: return false
        return shown.sameTarget(now) && now.tray.originSessionId == tray.originSessionId
    }

    fun submit(stop: Boolean) {
        if (busy || !current()) return
        scope.launch {
            runCatchingActive {
                val next = actions.send(
                    host.client, shown, stop, canSend = ::current,
                    verify = { host.answers.verifyAllow(allows = true) },
                    stopWorkflow = host::stopWorkflow,
                ) ?: return@runCatchingActive
                if (host.state.value.onlineEpoch != epoch || app.hostById(shown.hostId) !== host) return@runCatchingActive
                onUpdate(next)
                host.refreshAll()
            }.onFailure { app.showToast(it.message ?: YuyuStrings.t("Something went wrong")) }
        }
    }

    WorkflowStepHeldBar(
        tray = tray,
        isOnline = host.isOnline,
        busy = busy,
        onKeepGoing = { submit(stop = false) },
        onStopWorkflow = {
            if (tray.kind == WorkflowStepTrayKind.HELD_TALKING) confirming = true else submit(stop = true)
        },
        onBackToOrigin = {
            val id = tray.originSessionId
            if (id != null && !busy && current()) {
                val target = SessionRef(host.id, id)
                val route = host.sessionSummary(id)?.let { app.conversationRoute(host, it) } ?: AppRoute.Session(target)
                if (returnToOrigin != null && route == AppRoute.Session(target)) returnToOrigin(target)
                else onNavigate(route)
            }
        },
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
