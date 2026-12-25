package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine

internal data class NewBotHostChoice(
    val id: String,
    val name: String,
    val online: Boolean,
)

internal data class NewBotHomeSwitchedNotice(
    val fromName: String,
    val toName: String,
)

internal object YuyuNewBotText {
    fun homeComputerSwitched(fromName: String, toName: String): String {
        val safeFrom = visibleRequestSingleLine(fromName)
        val safeTo = visibleRequestSingleLine(toName)
        return if (YuyuStrings.isChinese()) {
            "「$safeFrom」已不可用，安家的电脑已换为「$safeTo」。"
        } else {
            "“$safeFrom” is no longer available. Home computer switched to “$safeTo”."
        }
    }
}

internal class NewBotHomeSelection(
    val selectedHostId: String?,
    val homeSwitchedNotice: NewBotHomeSwitchedNotice?,
    private val onSelectHost: (String, String) -> Unit,
) {
    fun selectHost(id: String, name: String) = onSelectHost(id, name)
}

internal class NewBotAgentSelection(
    val agentId: String,
    private val onSelectAgent: (String) -> Unit,
) {
    fun selectAgent(id: String) = onSelectAgent(id)
}

/**
 * Keeps the user's chosen home computer stable across unrelated hosts connecting or disconnecting.
 * Re-selects only when the chosen computer is genuinely offline or removed while another online
 * computer exists, and surfaces an explicit notice naming both computers when that happens.
 */
@Composable
internal fun rememberNewBotHomeSelection(
    initialHostId: String?,
    hosts: List<NewBotHostChoice>,
    onHomeComputerSwitched: (fromHostId: String?, toHostId: String, toHostName: String, automatic: Boolean) -> Unit = { _, _, _, _ -> },
): NewBotHomeSelection {
    val currentOnSwitched by rememberUpdatedState(onHomeComputerSwitched)
    var selectedHostId by remember(initialHostId) {
        mutableStateOf(
            initialHostId?.takeIf { it.isNotBlank() }
                ?: hosts.firstOrNull { it.online }?.id
                ?: hosts.firstOrNull()?.id,
        )
    }
    var lastKnownHostName by remember(initialHostId) {
        mutableStateOf(
            hosts.firstOrNull { it.id == selectedHostId }?.name?.takeIf { it.isNotBlank() }
                ?: selectedHostId.orEmpty(),
        )
    }
    var homeSwitchedNotice by remember(initialHostId) {
        mutableStateOf<NewBotHomeSwitchedNotice?>(null)
    }

    LaunchedEffect(hosts) {
        val online = hosts.filter { it.online }
        val currentId = selectedHostId
        val currentHost = currentId?.let { id -> hosts.firstOrNull { it.id == id } }
        if (currentHost != null && currentHost.online) {
            if (currentHost.name.isNotBlank()) {
                lastKnownHostName = currentHost.name
            }
            return@LaunchedEffect
        }
        if (currentId.isNullOrBlank()) {
            val next = online.firstOrNull() ?: hosts.firstOrNull() ?: return@LaunchedEffect
            selectedHostId = next.id
            lastKnownHostName = next.name.ifBlank { next.id }
            return@LaunchedEffect
        }
        if (online.isNotEmpty()) {
            val next = online.first()
            val fromName = currentHost?.name?.takeIf { it.isNotBlank() }
                ?: lastKnownHostName.takeIf { it.isNotBlank() }
                ?: currentId
            val toName = next.name.ifBlank { next.id }
            selectedHostId = next.id
            lastKnownHostName = toName
            homeSwitchedNotice = NewBotHomeSwitchedNotice(
                fromName = visibleRequestSingleLine(fromName),
                toName = visibleRequestSingleLine(toName),
            )
            currentOnSwitched(currentId, next.id, toName, true)
        }
    }

    return NewBotHomeSelection(
        selectedHostId = selectedHostId,
        homeSwitchedNotice = homeSwitchedNotice,
        onSelectHost = { id, name ->
            val previous = selectedHostId
            val resolvedName = name.ifBlank { id }
            homeSwitchedNotice = null
            selectedHostId = id
            lastKnownHostName = resolvedName
            if (previous != id) {
                currentOnSwitched(previous, id, resolvedName, false)
            }
        },
    )
}

/**
 * Keeps the user's chosen agent stable across unrelated agent list size changes.
 * Re-selects only when no agent is selected yet or the chosen agent genuinely disappears from a
 * non-empty list of available agents.
 */
@Composable
internal fun rememberNewBotAgentSelection(
    prefillKey: Any?,
    prefillAgentId: String?,
    selectedHostId: String?,
    availableAgentIds: List<String>,
    onAgentChanged: () -> Unit = {},
): NewBotAgentSelection {
    val currentOnAgentChanged by rememberUpdatedState(onAgentChanged)
    var agentId by remember(prefillKey) {
        mutableStateOf(
            prefillAgentId?.takeIf { it.isNotBlank() }
                ?: availableAgentIds.firstOrNull()
                ?: "",
        )
    }

    LaunchedEffect(selectedHostId, availableAgentIds) {
        if (availableAgentIds.isEmpty()) return@LaunchedEffect
        if (agentId.isNotBlank() && agentId in availableAgentIds) return@LaunchedEffect
        val next = availableAgentIds.first()
        val changed = agentId.isNotBlank() && agentId != next
        agentId = next
        if (changed) {
            currentOnAgentChanged()
        }
    }

    val effectiveAgentId = agentId.ifBlank { availableAgentIds.firstOrNull() ?: "claude-code" }
    return NewBotAgentSelection(
        agentId = effectiveAgentId,
        onSelectAgent = { nextId ->
            if (nextId != agentId) {
                agentId = nextId
                currentOnAgentChanged()
            }
        },
    )
}
