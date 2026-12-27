package com.anzhiyu.yuyucode.android.ui.tasks

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.kit.client.cancelTask
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.canStopImmediately
import com.anzhiyu.yuyucode.kit.model.workflowStep
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private fun TaskSummary.progressTitle(): String {
    val count = steps.size
    val progress = if (count == 0) "" else " " + (at ?: 1) + "/" + count
    return (if (needsYou || error) YuyuStrings.t("Needs you") else YuyuStrings.t("Workflow")) + progress
}

@Composable
internal fun WorkflowTabs(
    title: String,
    task: TaskSummary,
    onWorkflow: Boolean,
    onSelectSource: () -> Unit,
    onSelectTask: () -> Unit,
) {
    YuyuSegmentedControl(
        options = listOf(false to title, true to task.progressTitle()),
        selected = onWorkflow,
        onSelect = { if (it) onSelectTask() else onSelectSource() },
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
internal fun WorkflowStopDialog(
    task: TaskSummary,
    source: String?,
    stop: () -> Unit,
    back: (() -> Unit)?,
    dismiss: () -> Unit,
) {
    val colors = Palette.colors
    AlertDialog(
        onDismissRequest = dismiss,
        containerColor = colors.card,
        title = { Text(YuyuStrings.t("Stop this workflow?"), color = colors.ink) },
        text = {
            Text(
                if (source == null) YuyuStrings.t("The steps at work stop. Their sessions, the task's worktree and its branch stay.")
                else YuyuStrings.tf("“%@” will stop here. All work is kept. “%@” is unaffected. You’ll return there.",
                    task.workflowStep?.name ?: task.title, source),
                color = colors.ink2,
            )
        },
        confirmButton = { TextButton(onClick = stop) { Text(YuyuStrings.t("Stop workflow"), color = colors.dangerStrong) } },
        dismissButton = {
            Column(horizontalAlignment = Alignment.End) {
                if (back != null) TextButton(onClick = back) { Text(YuyuStrings.t("Keep running and return to chat")) }
                TextButton(onClick = dismiss) { Text(YuyuStrings.t("Cancel")) }
            }
        },
    )
}

@Composable
internal fun RunningWorkflowCard(host: HostModel, task: TaskSummary, title: String, enabled: Boolean, open: () -> Unit, error: (String) -> Unit) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var view by remember(task.id, task.updatedAt) { mutableStateOf<TaskView?>(null) }
    var confirm by remember(task.id) { mutableStateOf(false) }
    var busy by remember(task.id) { mutableStateOf(false) }
    LaunchedEffect(task.id, task.updatedAt, enabled) {
        if (enabled && (task.at ?: 1) == 1) view = runCatching { host.client.task(task.id) }.getOrNull()
    }
    val quick = task.canStopImmediately(view?.deliverables)
    fun cancel(check: Boolean) {
        if (busy || !enabled || !host.isOnline) return
        busy = true
        scope.launch {
            try {
                if (check) {
                    val fresh = host.client.task(task.id)
                    view = fresh
                    if (!fresh.summary.canStopImmediately(fresh.deliverables)) {
                        confirm = true
                        return@launch
                    }
                }
                host.client.cancelTask(task.id)
                host.refreshAll()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                e.message?.let(error)
            } finally { busy = false }
        }
    }
    YuyuCard(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
        backgroundColor = colors.subtle, borderColor = colors.line, cornerRadius = 18.dp,
        padding = PaddingValues(12.dp),
    ) {
        Text(YuyuStrings.t("Handed to workflow") + " · " + task.progressTitle(), style = YuyuType.facts, color = colors.primaryInk)
        Text(task.workflowStep?.name ?: task.title, style = YuyuType.body, color = colors.ink)
        Row {
            TextButton(onClick = open) { Text(YuyuStrings.t("Open")) }
            TextButton(onClick = { if (quick) cancel(true) else confirm = true }, enabled = enabled && !busy) {
                Text(if (quick) YuyuStrings.t("Started by mistake? Stop") else YuyuStrings.t("Stop…"))
            }
        }
    }
    if (confirm && enabled) WorkflowStopDialog(task, title, { confirm = false; cancel(false) }, { confirm = false }, { confirm = false })
}

@Composable
internal fun WorkflowSourceNotice(
    host: HostModel, view: TaskView, deleted: Boolean, archived: Boolean,
    restore: () -> Unit, onNavigate: (AppRoute) -> Unit,
) {
    val offline = !host.isOnline
    if (!offline && !deleted && !archived && view.hasSourceRecord) return
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            when {
                offline -> YuyuStrings.tf("%@ is offline. Showing the last connected view.", host.knownHost.name)
                archived -> YuyuStrings.t("Original conversation archived. Restore it to receive the result.")
                deleted -> YuyuStrings.t("Original conversation deleted")
                else -> YuyuStrings.t("No source recorded")
            },
            modifier = Modifier.weight(1f), style = YuyuType.facts, color = Palette.colors.ink2,
        )
        if (!offline && archived) TextButton(onClick = restore) { Text(YuyuStrings.t("Restore")) }
        else if (!offline) TextButton(
            modifier = Modifier.weight(1f),
            onClick = {
                val draft = buildString {
                    appendLine(YuyuStrings.tf("Use the results of “%@” to list what still needs checking.", view.title))
                    appendLine("get_task: " + view.id)
                    view.deliverables.orEmpty().forEach {
                        appendLine(when (it) {
                            is TaskDeliveryEntry.Deliverable.PullRequest -> it.url
                            is TaskDeliveryEntry.Deliverable.Document -> it.title + " · " + it.artifactId
                            is TaskDeliveryEntry.Deliverable.File -> it.path
                            is TaskDeliveryEntry.Deliverable.Link -> it.url
                        })
                    }
                }
                onNavigate(AppRoute.NewSession(NewSessionTarget(hostId = host.id, projectPath = view.summary.projectPath, draft = draft)))
            },
        ) { Text(YuyuStrings.t("Start a new conversation with the outputs")) }
    }
}
