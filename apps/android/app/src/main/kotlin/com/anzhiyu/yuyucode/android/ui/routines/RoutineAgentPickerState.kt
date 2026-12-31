package com.anzhiyu.yuyucode.android.ui.routines

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.model.RoutineAgentSelection
import com.anzhiyu.yuyucode.kit.model.menuAgents

internal data class RoutineAgentState(val ready: Boolean, val showUnavailable: Boolean)

/** Keep the draft's agent while the list loads, but only allow a current choice or a Bot. */
@Composable
internal fun reconcileRoutineAgent(
    host: HostUiState?,
    selection: RoutineAgentSelection,
    followingBot: Boolean,
    onChange: (RoutineAgentSelection) -> Unit,
): RoutineAgentState {
    val ids = remember(host?.agents) { host?.agents.orEmpty().menuAgents().map { it.id } }
    var previousHostId by remember { mutableStateOf(host?.id) }
    val switched = previousHostId != host?.id
    val available = followingBot || selection.agentId in ids
    LaunchedEffect(host?.id, ids, followingBot, selection.agentId) {
        previousHostId = host?.id
        val nextId = if (!available && ids.isNotEmpty()) ids.first() else selection.agentId
        if (switched || nextId != selection.agentId) {
            onChange(selection.copy(agentId = nextId, options = emptyList()))
        }
    }
    return RoutineAgentState(
        ready = available && !switched,
        showUnavailable = host != null && host.isRoutineHostOnline() && !followingBot &&
            host.agents.isNotEmpty() && ids.isEmpty(),
    )
}
