package com.anzhiyu.yuyucode.android.ui.projects

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.kit.client.runningWork
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.RunningWork
import com.anzhiyu.yuyucode.kit.model.SessionSummary

/** Helper computing the confirmation message before removing a project from Kettu. */
object ProjectRemoval {
    fun sessions(host: HostModel, path: String): List<SessionSummary> =
        host.state.value.sessions.filter { it.projectPath == path && it.parentId == null && !it.scratch }

    suspend fun stopping(host: HostModel, path: String): List<RunningWork> {
        val runningIds = sessions(host, path).filter { it.status.isRunning }.map { it.id }
        if (runningIds.isEmpty()) return emptyList()
        return runCatching { host.client.runningWork(runningIds) }.getOrDefault(emptyList())
    }

    fun message(host: HostModel, path: String, stopping: List<RunningWork>): String {
        val hostState = host.state.value
        val all = sessions(host, path)
        val count = all.size
        val running = all.filter { it.status.isRunning }
        val parts = mutableListOf<String>()
        if (count > 0) {
            parts.add(YuyuStrings.tf("Its %d sessions leave Kettu.", count))
        }
        val named = stopping.mapNotNull { work ->
            work.title?.takeIf { it.isNotBlank() }
                ?: hostState.sessions.firstOrNull { it.id == work.sessionId }?.title?.takeIf { it.isNotBlank() }
        }
        if (named.isNotEmpty()) {
            val listText = named.take(3).joinToString(", ")
            parts.add(
                if (named.size == 1) {
                    YuyuStrings.tf("%@ is running and stops.", listText)
                } else {
                    YuyuStrings.tf("%@ are running and stop.", listText)
                },
            )
        } else if (running.isNotEmpty()) {
            parts.add(YuyuStrings.tf("%d running sessions stop.", running.size))
        }
        val stay = YuyuStrings.tf("The folder and its files stay on %@.", hostState.name)
        return if (parts.isEmpty()) stay else parts.joinToString(" ") + "\n\n" + stay
    }
}

/**
 * Confirmation dialog checking `sessions.runningWork` before removing [project] from Kettu
 * (its folder and files remain untouched on disk).
 */
@Composable
fun ProjectRemovalDialog(
    host: HostModel,
    project: Project?,
    onDismiss: () -> Unit,
    onRemoved: () -> Unit = {},
) {
    if (project == null) return
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var stopping by remember(host.id, project.path) { mutableStateOf<List<RunningWork>>(emptyList()) }
    var ready by remember(host.id, project.path) { mutableStateOf(false) }

    LaunchedEffect(host.id, project.path) {
        stopping = ProjectRemoval.stopping(host, project.path)
        ready = true
    }

    if (!ready) return

    val messageText = remember(host.id, project.path, stopping) {
        ProjectRemoval.message(host, project.path, stopping)
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Text(
                text = YuyuStrings.tf("Remove %@?", project.name),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
        },
        text = {
            Text(
                text = messageText,
                style = YuyuType.body,
                color = colors.ink2,
            )
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(YuyuStrings.t("Cancel"), color = colors.ink2)
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    onDismiss()
                    scope.launch {
                        host.removeProject(project.path)
                            .onSuccess { onRemoved() }
                            .onFailure { host.reportActionError(it.message) }
                    }
                },
            ) {
                Text(YuyuStrings.t("Remove"), color = colors.danger)
            }
        },
    )
}
