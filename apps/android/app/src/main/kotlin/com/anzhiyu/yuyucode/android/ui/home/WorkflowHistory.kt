package com.anzhiyu.yuyucode.android.ui.home

import android.content.Context
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.kit.model.TaskStatus

@Composable
internal fun WorkflowHistory(item: HomeProject, open: (String) -> Unit) {
    val context = LocalContext.current
    val prefs = remember(context) { context.getSharedPreferences("kettu_app_prefs", Context.MODE_PRIVATE) }
    val firstVisit = remember(prefs) {
        prefs.getLong("workflow-history-first-visit", 0).takeIf { it != 0L } ?: System.currentTimeMillis().also {
            prefs.edit().putLong("workflow-history-first-visit", it).apply()
        }
    }
    if (item.history.isEmpty()) return
    val colors = Palette.colors
    var expanded by remember(item.id) { mutableStateOf(false) }
    var tip by remember(item.id) {
        mutableStateOf(!prefs.getBoolean("workflow-history-dismissed", false) &&
            item.history.any { (it.endedAt ?: it.updatedAt) < firstVisit })
    }
    Box {
        Row(
            Modifier.clickable(onClickLabel = YuyuStrings.t("Workflow history")) { expanded = true }
                .padding(horizontal = 6.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Clock, size = 15.dp, tint = colors.ink2)
            Text(item.history.size.toString(), style = YuyuType.facts, color = colors.ink2)
        }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            Text(YuyuStrings.t("Workflow history"), Modifier.padding(12.dp), style = YuyuType.navTitle)
            for (task in item.history) {
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(task.title, style = YuyuType.body)
                            Text(
                                when (task.status) {
                                    TaskStatus.DONE -> YuyuStrings.t("Workflow returned")
                                    TaskStatus.DROPPED -> YuyuStrings.t("Workflow ended early")
                                    else -> YuyuStrings.tf("Stopped at step %lld", task.at ?: 1)
                                },
                                style = YuyuType.facts, color = colors.ink2,
                            )
                        }
                    },
                    onClick = { expanded = false; open(task.id) },
                )
            }
        }
        if (tip) {
            LaunchedEffect(Unit) {
                if (prefs.getBoolean("workflow-history-dismissed", false)) tip = false
                else prefs.edit().putBoolean("workflow-history-dismissed", true).apply()
            }
            DropdownMenu(tip, onDismissRequest = { tip = false }) {
                DropdownMenuItem(
                    text = { Text(YuyuStrings.t("Past workflows moved here. Your conversations are still in place.")) },
                    onClick = { tip = false; expanded = true },
                )
                DropdownMenuItem(text = { Text(YuyuStrings.t("Got it")) }, onClick = { tip = false })
            }
        }
    }
}
