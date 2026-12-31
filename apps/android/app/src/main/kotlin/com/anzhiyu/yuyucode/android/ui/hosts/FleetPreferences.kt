package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.TextButton
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.kit.client.hostSettings
import com.anzhiyu.yuyucode.kit.client.updateHostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.automaticEnabled
import com.anzhiyu.yuyucode.kit.model.automaticPatch
import com.anzhiyu.yuyucode.kit.model.channelPatch
import com.anzhiyu.yuyucode.kit.model.channelSummary
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private data class Computer(val host: HostModel, val epoch: Long) {
    fun current(app: AppModel): Boolean {
        val state = host.state.value
        return app.hostById(host.id) === host && state.onlineEpoch == epoch &&
            !state.changingAccount && state.hostDetails?.updates != false
    }
}

@Composable
internal fun FleetPreferences(app: AppModel, hosts: List<HostModel>) {
    val colors = Palette.colors
    val rows = remember { mutableStateMapOf<Computer, HostSettings.Updates>() }
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
    var failures by remember { mutableStateOf<List<String>>(emptyList()) }
    val available = hosts.mapNotNull { host ->
        val state by host.state.collectAsState()
        val epoch = state.onlineEpoch
        if (epoch != null && !state.changingAccount && state.hostDetails?.updates != false) Computer(host, epoch) else null
    }
    available.forEach { computer ->
        key(computer) {
            DisposableEffect(computer) { onDispose { rows.remove(computer) } }
            LaunchedEffect(computer) {
                val settings = runCatchingActive { computer.host.client.hostSettings() }.getOrNull()
                if (settings != null && computer.current(app)) rows[computer] = settings.updates
            }
        }
    }
    val visible = available.mapNotNull { computer -> rows[computer]?.let { computer to it } }
    if (visible.isEmpty()) return
    val modes = visible.map { it.second }

    fun change(patch: (HostSettings.Updates) -> HostSettingsPatch?) {
        if (saving) return
        val targets = visible.filter { patch(it.second) != null }
        if (targets.isEmpty()) return
        saving = true
        failures = emptyList()
        scope.launch {
            try {
                for ((computer, _) in targets) {
                    val host = computer.host
                    runCatchingActive {
                        currentCoroutineContext().ensureActive()
                        check(computer.current(app))
                        val latest = host.client.hostSettings().updates
                        currentCoroutineContext().ensureActive()
                        check(computer.current(app))
                        val edit = patch(latest)
                        val saved = if (edit == null) latest else host.client.updateHostSettings(edit).updates
                        if (computer.current(app)) rows[computer] = saved
                    }.onFailure { failures = failures + host.state.value.name }
                }
            } finally {
                saving = false
            }
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(YuyuStrings.t("From now on"), style = YuyuType.section, color = colors.ink3)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(YuyuStrings.t("Update by itself"), Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink)
            YuyuSwitch(
                checked = modes.all { it.automaticEnabled },
                enabled = !saving,
                label = YuyuStrings.t("Update by itself"),
                onCheckedChange = { enabled -> change { it.automaticPatch(enabled) } },
            )
        }
        modes.channelSummary()?.let { channel ->
            var expanded by remember { mutableStateOf(false) }
            val labels = mapOf("stable" to YuyuStrings.t("Stable"), "beta" to YuyuStrings.t("Beta"))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(YuyuStrings.t("Channel"), Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink)
                Box {
                    TextButton(onClick = { expanded = true }, enabled = !saving) {
                        Text(labels[channel] ?: YuyuStrings.t("Mixed"))
                    }
                    DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                        labels.forEach { (option, label) ->
                            DropdownMenuItem(
                                text = { Text(label) },
                                trailingIcon = { if (channel == option) Text("✓") },
                                onClick = {
                                    expanded = false
                                    change { it.channelPatch(option) }
                                },
                            )
                        }
                    }
                }
            }
        }
        if (failures.isNotEmpty()) {
            Text(YuyuStrings.t("Some items could not be updated") + " · " + failures.joinToString(), color = colors.danger)
        }
        Text(
            YuyuStrings.t(if (hosts.size > 1) {
                "For every computer that is online. One with unsaved files is never restarted by itself."
            } else "A computer with unsaved files is never restarted by itself."),
            style = YuyuType.facts,
            color = colors.ink3,
        )
    }
}
