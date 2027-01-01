package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.foundation.layout.*
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.kit.model.AgentLimitPolicy
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AgentLimitSettings(
    app: AppModel,
    host: HostModel,
    policy: AgentLimitPolicy,
    agents: List<AgentStatus>,
    detail: Boolean = false,
) {
    val state by host.state.collectAsState()
    val epoch = state.onlineEpoch
    val scope = rememberCoroutineScope()
    val colors = Palette.colors
    val rows = if (detail) agents else agents.filter {
        it.canStart && it.registered != false && policy.hasRule(it.id)
    }.distinctBy { it.id }
    var editing by remember(host, epoch) { mutableStateOf<String?>(null) }
    var saving by remember(host, epoch) { mutableStateOf(false) }
    var error by remember(host, epoch) { mutableStateOf<String?>(null) }
    val enabled = epoch != null && !state.changingAccount && !saving

    fun save(id: String?, wait: Boolean?) {
        fun current(): Boolean = app.hostById(host.id) === host && !app.lock.locked.value &&
            epoch != null && host.state.value.onlineEpoch == epoch && !host.state.value.changingAccount
        if (saving || !current()) return
        saving = true
        error = null
        scope.launch {
            try {
                val result = runCatchingActive {
                    host.saveLimitPolicy(policy, id, wait, ::current)
                }
                if (current()) result.onSuccess {
                    if (it) editing = null else error = t("Settings changed on the computer. Choose again.")
                }.onFailure { error = t("Something went wrong. Try again.") }
            } finally {
                saving = false
            }
        }
    }

    if (!detail) YuyuSectionHeader(title = t("When a plan runs out"))
    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
        if (!detail) policy.defaultWait?.let { on ->
            Box(Modifier.padding(16.dp)) {
                HostSwitchRow(
                    title = t("Carry on once the plan resets"),
                    subtitle = t("A session that stopped goes on by itself"),
                    checked = on,
                    enabled = enabled,
                    onCheckedChange = { save(null, it) },
                )
            }
        }
        rows.forEach { agent ->
            if (!detail) HostCardDivider()
            HostNavRow(
                title = if (detail) t("When the quota runs out") else agent.name,
                value = if (!policy.hasRule(agent.id)) t("Follow computer")
                    else if (policy.continuesAfterReset(agent.id)) t("Continue after reset") else t("Stop"),
                enabled = enabled,
                onClick = { editing = agent.id },
            )
        }
    }
    if (!detail && rows.isNotEmpty()) {
        Text(t("Agents listed here have their own setting and don’t follow the switch."),
            style = YuyuType.facts, color = colors.ink3)
    }
    error?.let { Text(it, color = colors.danger) }
    val agent = rows.firstOrNull { it.id == editing } ?: return
    ModalBottomSheet(
        onDismissRequest = { editing = null },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            Text(t("When the quota runs out"), style = YuyuType.navTitle, color = colors.ink)
            Text(agent.name, style = YuyuType.facts, color = colors.ink2)
            error?.let { Text(it, color = colors.danger) }
            val choice = if (policy.hasRule(agent.id)) policy.continuesAfterReset(agent.id) else null
            for (wait in listOf(null, true, false)) {
                val selected = choice == wait
                HostNavRow(
                    title = when (wait) {
                        null -> t("Follow computer")
                        true -> t("Continue after reset")
                        false -> t("Stop")
                    },
                    subtitle = when (wait) {
                        null -> if (policy.defaultWait != false) t("Continue after reset") else t("Stop")
                        true -> t("Wait for the quota to reset, then go on.")
                        false -> t("Stop the session and wait for you.")
                    },
                    icon = if (selected) YuyuIcon.Check else null,
                    showChevron = false,
                    enabled = enabled,
                    onClick = { if (!selected) save(agent.id, wait) },
                )
            }
        }
    }
}
