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
import com.anzhiyu.yuyucode.kit.client.hostSettings
import com.anzhiyu.yuyucode.kit.client.updateHostSettings
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.continuesAfterReset
import com.anzhiyu.yuyucode.kit.model.limitPatch
import com.anzhiyu.yuyucode.kit.model.toolsAgents
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AgentLimitSettings(
    app: AppModel,
    host: HostModel,
    settings: HostSettings,
    agents: List<AgentStatus>,
    detail: Boolean = false,
    onSaved: (HostSettings) -> Unit,
) {
    val state by host.state.collectAsState()
    val epoch = state.onlineEpoch
    val scope = rememberCoroutineScope()
    val colors = Palette.colors
    val rows = if (detail) agents else agents.toolsAgents().filter { settings.atLimit?.containsKey(it.id) == true }
    var editing by remember(host, epoch) { mutableStateOf<String?>(null) }
    var saving by remember(host, epoch) { mutableStateOf(false) }
    var failed by remember(host, epoch) { mutableStateOf(false) }
    val enabled = epoch != null && !state.changingAccount && !saving

    fun save(id: String?, wait: Boolean) {
        fun current(): Boolean = app.hostById(host.id) === host && !app.lock.locked.value &&
            epoch != null && host.state.value.onlineEpoch == epoch && !host.state.value.changingAccount
        if (saving || !current()) return
        saving = true
        failed = false
        scope.launch {
            try {
                val result = runCatchingActive {
                    val patch = requireNotNull(host.client.hostSettings().limitPatch(id, wait))
                    check(current())
                    host.client.updateHostSettings(patch)
                }
                if (current()) result.onSuccess {
                    editing = null
                    onSaved(it)
                }.onFailure { failed = true }
            } finally {
                saving = false
            }
        }
    }

    if (!detail) YuyuSectionHeader(title = t("When a plan runs out"))
    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
        if (!detail) settings.general.continueAfterLimit?.let { on ->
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
                value = if (settings.continuesAfterReset(agent.id)) t("Continue after reset") else t("Stop"),
                enabled = enabled,
                onClick = { editing = agent.id },
            )
        }
    }
    if (!detail && rows.isNotEmpty()) {
        Text(t("Agents listed here have their own setting and don’t follow the switch."),
            style = YuyuType.facts, color = colors.ink3)
    }
    if (failed) Text(t("Something went wrong. Try again."), color = colors.danger)
    val agent = rows.firstOrNull { it.id == editing } ?: return
    ModalBottomSheet(
        onDismissRequest = { editing = null },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            Text(t("When the quota runs out"), style = YuyuType.navTitle, color = colors.ink)
            Text(agent.name, style = YuyuType.facts, color = colors.ink2)
            if (failed) Text(t("Something went wrong. Try again."), color = colors.danger)
            for (wait in listOf(true, false)) {
                val selected = settings.continuesAfterReset(agent.id) == wait
                HostNavRow(
                    title = if (wait) t("Continue after reset") else t("Stop"),
                    subtitle = if (wait) t("Wait for the quota to reset, then go on.") else t("Stop the session and wait for you."),
                    icon = if (selected) YuyuIcon.Check else null,
                    showChevron = false,
                    enabled = enabled,
                    onClick = { if (!selected) save(agent.id, wait) },
                )
            }
        }
    }
}
