package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.kit.model.SessionTaskRef
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.remoteStepTask
import com.anzhiyu.yuyucode.kit.model.workflowForStepSession
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

/** The workflow this session does a step of, and the computer that runs it. */
internal data class StepWorkflow(val host: HostModel, val task: TaskSummary)

internal fun pickRemoteStepWorkflow(
    hosts: List<HostModel>,
    tasksByHost: List<List<TaskSummary>>,
    sessionHostId: String,
    sessionId: String,
): StepWorkflow? {
    var best: StepWorkflow? = null
    for (i in hosts.indices) {
        val found = remoteStepTask(tasksByHost[i], sessionHostId, sessionId) ?: continue
        if (best == null || isBetterStepWorkflow(found, best.task)) {
            best = StepWorkflow(hosts[i], found)
        }
    }
    return best
}

private fun isBetterStepWorkflow(candidate: TaskSummary, current: TaskSummary): Boolean {
    val candidateRunning = candidate.status == TaskStatus.RUNNING
    val currentRunning = current.status == TaskStatus.RUNNING
    if (candidateRunning != currentRunning) return candidateRunning
    return candidate.updatedAt > current.updatedAt
}

@Composable
internal fun rememberStepWorkflow(
    app: AppModel,
    host: HostModel,
    tasks: List<TaskSummary>,
    sessionRef: SessionRef,
    taskRef: SessionTaskRef?,
): StepWorkflow? {
    val local = remember(tasks, sessionRef.sessionId, taskRef) {
        workflowForStepSession(
            tasks = tasks,
            sessionId = sessionRef.sessionId,
            ref = taskRef,
        )
    }
    if (local != null) return StepWorkflow(host, local)
    if (taskRef != null) return null

    val hosts by app.state.collectSliceAsState { it.hosts }
    val others = remember(hosts, host) { hosts.filter { it !== host && it.id != host.id } }
    if (others.isEmpty()) return null

    return key(others, sessionRef) {
        val initial = remember(others, sessionRef) {
            pickRemoteStepWorkflow(
                hosts = others,
                tasksByHost = others.map { it.state.value.tasks },
                sessionHostId = sessionRef.hostId,
                sessionId = sessionRef.sessionId,
            )
        }
        val remote by produceState(initial, others, sessionRef) {
            val flows = others.map { other ->
                other.state.map { it.tasks }.distinctUntilChanged { a, b -> a === b }
            }
            combine(flows) { taskLists ->
                pickRemoteStepWorkflow(
                    hosts = others,
                    tasksByHost = taskLists.asList(),
                    sessionHostId = sessionRef.hostId,
                    sessionId = sessionRef.sessionId,
                )
            }.collect { value = it }
        }
        remote
    }
}
