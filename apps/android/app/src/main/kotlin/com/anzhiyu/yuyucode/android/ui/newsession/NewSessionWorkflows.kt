package com.anzhiyu.yuyucode.android.ui.newsession

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.workflows
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry

/** What [hostId] answered when asked for its workflows; [entries] is null when it could not be read. */
internal data class NewSessionWorkflows(
    val hostId: String,
    val entries: List<WorkflowEntry>?,
    val problem: String? = null,
)

internal fun NewSessionWorkflows?.forHost(hostId: String?): NewSessionWorkflows? =
    if (hostId == null) null else this?.takeIf { it.hostId == hostId }

internal suspend fun loadNewSessionWorkflows(
    hostId: String,
    isCurrent: () -> Boolean,
    currentWorkflows: () -> NewSessionWorkflows?,
    currentSelectedWorkflowId: () -> String?,
    fetch: suspend () -> List<WorkflowEntry>,
    onWorkflows: (NewSessionWorkflows) -> Unit,
    onSelectedWorkflowId: (String?) -> Unit,
) {
    val result = runCatchingActive { fetch() }
    if (!isCurrent()) return
    result.onSuccess { entries ->
        val usable = entries.filter { it.usable }
        onWorkflows(NewSessionWorkflows(hostId = hostId, entries = usable))
        val selected = currentSelectedWorkflowId()
        if (selected == null || usable.none { it.id == selected }) {
            onSelectedWorkflowId(usable.firstOrNull()?.id)
        }
    }.onFailure { error ->
        val prior = currentWorkflows()?.takeIf { it.hostId == hostId && it.entries != null }
        if (prior == null) {
            onWorkflows(
                NewSessionWorkflows(
                    hostId = hostId,
                    entries = null,
                    problem = error.message?.takeIf { it.isNotBlank() },
                ),
            )
        }
    }
}

@Composable
internal fun SyncNewSessionWorkflowsEffect(
    composeKind: ComposeKind,
    selectedHost: HostModel?,
    isOnline: Boolean,
    onlineEpoch: Long?,
    reloadToken: Int,
    currentComposeKind: () -> ComposeKind,
    currentSelectedHostId: () -> String?,
    currentWorkflows: () -> NewSessionWorkflows?,
    currentSelectedWorkflowId: () -> String?,
    onWorkflows: (NewSessionWorkflows) -> Unit,
    onSelectedWorkflowId: (String?) -> Unit,
) {
    LaunchedEffect(composeKind, selectedHost?.id, isOnline, onlineEpoch, reloadToken) {
        val h = selectedHost ?: return@LaunchedEffect
        if (composeKind != ComposeKind.Workflow || !isOnline) return@LaunchedEffect
        loadNewSessionWorkflows(
            hostId = h.id,
            isCurrent = { currentComposeKind() == ComposeKind.Workflow && currentSelectedHostId() == h.id },
            currentWorkflows = currentWorkflows,
            currentSelectedWorkflowId = currentSelectedWorkflowId,
            fetch = { h.client.workflows() },
            onWorkflows = onWorkflows,
            onSelectedWorkflowId = onSelectedWorkflowId,
        )
    }
}
