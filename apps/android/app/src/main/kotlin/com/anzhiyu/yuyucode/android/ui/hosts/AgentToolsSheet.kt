package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.client.setAgentTools
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.toolsAgents
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AgentToolsRow(app: AppModel, host: HostModel, settings: HostSettings, onSaved: (HostSettings) -> Unit) {
    if (!settings.reportsAgentTools) return
    val state by host.state.collectAsState()
    val epoch = state.onlineEpoch
    val agents = remember(state.agents) { state.agents.toolsAgents() }
    val off = settings.mcp.kettu.off
    val count = agents.count { it.id !in off }
    val available = epoch != null && !state.changingAccount && host.hasAuthoritativeAgents
    var opened by remember(host, epoch) { mutableStateOf(false) }
    HostCardDivider()
    HostNavRow(
        title = YuyuStrings.t("Kettu tools"),
        subtitle = YuyuStrings.t("Plans, artifacts and sessions for agents"),
        icon = YuyuIcon.Plug,
        value = when {
            !available || agents.isEmpty() -> null
            count == 0 -> YuyuStrings.t("Off")
            count == agents.size -> YuyuStrings.t("On")
            else -> YuyuStrings.tf("%lld of %lld on", count, agents.size)
        },
        enabled = available,
        onClick = { opened = true },
    )
    if (!opened || !available) return
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val colors = Palette.colors
    ModalBottomSheet(
        onDismissRequest = { opened = false },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)) {
            Text(YuyuStrings.t("Kettu tools"), style = YuyuType.navTitle, color = colors.ink)
            Text(state.name, style = YuyuType.facts, color = colors.ink2)
            if (agents.isEmpty()) {
                Text(YuyuStrings.tf("Install a harness on %@ and its agent shows here.", state.name))
            }
            if (failed) Text(YuyuStrings.t("Something went wrong. Try again."), color = colors.danger)
            agents.forEach { agent ->
                HostCardDivider(startIndent = 0.dp)
                HostSwitchRow(
                    title = agent.name,
                    checked = agent.id !in off,
                    enabled = !saving,
                    onCheckedChange = { on ->
                        fun current(): Boolean {
                            val live = host.state.value
                            return opened && app.hostById(host.id) === host && !app.lock.locked.value &&
                                live.onlineEpoch == epoch && !live.changingAccount && host.hasAuthoritativeAgents &&
                                live.agents.toolsAgents().any { it.id == agent.id && it.harnessId == agent.harnessId }
                        }
                        if (!saving && current()) {
                            saving = true
                            failed = false
                            scope.launch {
                                try {
                                    val result = runCatchingActive { host.client.setAgentTools(agent.id, on, ::current) }
                                    if (current()) result.onSuccess(onSaved).onFailure { failed = true }
                                } finally {
                                    saving = false
                                }
                            }
                        }
                    },
                )
            }
            Text(YuyuStrings.t("Plans, artifacts and sessions for agents"), style = YuyuType.facts, color = colors.ink2)
        }
    }
}
