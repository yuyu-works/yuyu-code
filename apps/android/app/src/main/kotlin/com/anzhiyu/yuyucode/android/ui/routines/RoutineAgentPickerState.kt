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
    stagedHostId: String? = null,
    initialSelection: RoutineAgentSelection? = null,
    onChange: (RoutineAgentSelection) -> Unit,
): RoutineAgentState {
    val ids = remember(host?.agents) { host?.agents.orEmpty().menuAgents().map { it.id } }
    var previousHostId by remember { mutableStateOf(host?.id) }
    val switched = previousHostId != host?.id
    val available = followingBot || selection.agentId in ids
    LaunchedEffect(host?.id, ids, followingBot, selection.agentId) {
        previousHostId = host?.id
        val candidate = when {
            !switched -> selection
            stagedHostId != null && stagedHostId == host?.id && initialSelection != null &&
                !followingBot && !selection.agentChanged -> initialSelection
            else -> selection.copy(options = emptyList())
        }
        // The original ID can be unchanged on return, so validate it in this same effect.
        val next = if (!followingBot && ids.isNotEmpty() && candidate.agentId !in ids) {
            candidate.copy(agentId = ids.first(), options = emptyList())
        } else {
            candidate
        }
        if (next != selection) onChange(next)
    }
    return RoutineAgentState(
        ready = available && !switched,
        showUnavailable = host != null && host.isRoutineHostOnline() && !followingBot &&
            host.agents.isNotEmpty() && ids.isEmpty(),
    )
}
