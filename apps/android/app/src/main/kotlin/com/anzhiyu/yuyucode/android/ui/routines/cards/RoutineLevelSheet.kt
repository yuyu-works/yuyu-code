package com.anzhiyu.yuyucode.android.ui.routines.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.routines.RoutineDetailAutoSaveCoordinator
import com.anzhiyu.yuyucode.android.ui.routines.RoutineDetailAutoSaveCoordinator.FullAccessGrantOutcome
import com.anzhiyu.yuyucode.android.ui.routines.fullAccessConfirmMessage
import com.anzhiyu.yuyucode.android.ui.routines.fullAccessDetail
import com.anzhiyu.yuyucode.android.ui.routines.fullAccessWarning
import com.anzhiyu.yuyucode.kit.model.PermissionScope.Level
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineChange
import kotlinx.coroutines.flow.first

internal fun levelLabel(level: Level, full: Boolean): String = if (full) t("Full access") else when (level) {
    Level.READ -> t("Read only")
    Level.EDIT -> t("Edit the project")
    Level.COMMANDS -> t("Edit and run commands")
}

internal fun permissionModeLabel(mode: String): String = when (mode) {
    "ask" -> t("Ask each time")
    "accept-edits" -> t("Accept edits")
    "auto" -> t("Auto")
    "full-access" -> t("Full access")
    else -> mode
}

internal fun routineLevelChange(
    target: Routine,
    level: Level,
    full: Boolean,
    keepPreset: Boolean,
    fullAvailable: Boolean,
): RoutineChange.Scope? {
    val preset = target.standalonePermissionMode
    if (keepPreset) return null
    if (preset == null && level == target.scope.level && full == target.hasBotFullAccess) return null
    if (full) return null
    return RoutineChange.Scope(
        scope = target.scope.copy(level = level),
        botFullAccess = if (fullAvailable) false else null,
        clearPermissionMode = preset != null,
    )
}

internal fun changedRoutineMessage() = t("This routine changed. Review it and confirm again.")

// The existing grant path owns verification, the host re-read and the final target comparison.
// Never chain a Commands write to a pending grant: cancelling verification must not raise the scope.
internal suspend fun RoutineDetailAutoSaveCoordinator.confirmAccess(app: AppModel, target: Routine) {
    when (grantFullAccess(target) { app.lock.mayChooseFullAccess(requireAppLock = true) }) {
        FullAccessGrantOutcome.TARGET_CHANGED -> app.showToast(changedRoutineMessage())
        FullAccessGrantOutcome.ABORTED -> app.showToast(t("Full access was not saved."))
        FullAccessGrantOutcome.SUBMITTED -> {
            val saved = state.first { !it.saving }.routine
            if (saved?.hasBotFullAccess != true) app.showToast(t("Full access was not saved."))
        }
    }
}

@Composable
internal fun RoutineLevelSheet(
    target: Routine, coordinator: RoutineDetailAutoSaveCoordinator, zh: Boolean, online: Boolean,
    onDismiss: () -> Unit, onChange: (RoutineChange.Scope) -> Unit, onConfirm: (Routine) -> Unit,
) {
    val colors = Palette.colors
    val fullAvailable = coordinator.displayedBotFullAccess(target, online) != null
    val preset = target.standalonePermissionMode
    val commandsSaved = target.scope.level == Level.COMMANDS
    var level by remember { mutableStateOf(target.scope.level) }
    var full by remember { mutableStateOf(target.hasBotFullAccess) }
    var keepPreset by remember { mutableStateOf(preset != null) }
    var confirming by remember { mutableStateOf(false) }

    RoutineEditSheet(t("Permissions"), online, onDismiss, onSave = {
        when {
            keepPreset -> onDismiss()
            preset == null && level == target.scope.level && full == target.hasBotFullAccess -> onDismiss()
            full -> confirming = true
            else -> routineLevelChange(target, level, full, keepPreset, fullAvailable)?.let(onChange) ?: onDismiss()
        }
    }, valid = !full || (fullAvailable && commandsSaved)) {
        val shape = routineShape(22.dp)
        Column(Modifier.fillMaxWidth().clip(shape).background(colors.card).border(0.5.dp, colors.line, shape)) {
            val levels = Level.entries.map { it to false } + if (fullAvailable) listOf(Level.COMMANDS to true) else emptyList()
            levels.forEachIndexed { i, (candidate, grant) ->
                val active = !keepPreset && level == candidate && full == grant
                val enabled = !grant || commandsSaved
                if (i > 0) HorizontalDivider(Modifier.padding(start = 16.dp), thickness = 0.5.dp, color = colors.lineSubtle)
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 52.dp).semantics { selected = active }
                        .clickable(enabled = enabled, role = Role.RadioButton) {
                            level = candidate
                            full = grant
                            keepPreset = false
                        }.padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(levelLabel(candidate, grant), style = YuyuType.body.copy(fontSize = 16.sp),
                            color = when {
                                active -> colors.control
                                !enabled -> colors.ink3
                                else -> colors.ink
                            })
                        if (grant) {
                            Text(fullAccessDetail(zh), style = YuyuType.facts, color = colors.ink2)
                            if (!commandsSaved) Text(t("Save “Edit and run commands” first to enable Full access."),
                                style = YuyuType.facts, color = colors.warning)
                        }
                    }
                    if (active) YuyuIconView(YuyuIcon.Check, size = 18.dp, tint = colors.control)
                }
            }
            if (preset != null) {
                HorizontalDivider(Modifier.padding(start = 16.dp), thickness = 0.5.dp, color = colors.lineSubtle)
                val active = keepPreset
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 52.dp).semantics { selected = active }
                        .clickable(role = Role.RadioButton) {
                            keepPreset = true
                            full = false
                        }.padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            permissionModeLabel(preset),
                            style = YuyuType.body.copy(fontSize = 16.sp),
                            color = if (active) colors.control else colors.ink,
                        )
                    }
                    if (active) YuyuIconView(YuyuIcon.Check, size = 18.dp, tint = colors.control)
                }
            }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
            if (keepPreset && preset == "full-access") {
                Text(fullAccessWarning(zh), Modifier.padding(top = 12.dp), style = YuyuType.facts, color = colors.dangerStrong)
                Text(
                    t("A run stops at its time limit, including time spent waiting for approval."),
                    Modifier.padding(vertical = 8.dp),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            } else {
                Text(t("Anything else needs your approval."), Modifier.padding(vertical = 12.dp), style = YuyuType.facts, color = colors.ink3)
                if (fullAvailable) {
                    if (full) Text(fullAccessWarning(zh), style = YuyuType.facts, color = colors.dangerStrong)
                    Text(t("Each project session uses the lower of this routine’s permissions and the Bot’s grant for that target. The Bot’s own workspace is limited to editing and running commands."),
                        Modifier.padding(vertical = 8.dp), style = YuyuType.facts, color = colors.ink3)
                }
            }
        }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            containerColor = colors.card,
            title = { Text(t("Grant Full access?"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(fullAccessConfirmMessage(zh), style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(enabled = online && coordinator.supportsBotFullAccess(target), onClick = {
                    confirming = false
                    onConfirm(target)
                }) { Text(t("Allow Full access"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirming = false }) { Text(t("Cancel"), color = colors.ink2) }
            },
        )
    }
}
