package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.marketplace.rememberPublishingAccount
import com.anzhiyu.yuyucode.kit.client.publishTaskWorkflow
import com.anzhiyu.yuyucode.kit.client.saveTaskWorkflow
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.client.workflows
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.Workflow
import kotlinx.coroutines.launch

/** The workflow an agent wrote for one task, under its result: to keep it, or to publish it. */
@Composable
internal fun WrittenWorkflow(
    entry: TaskDeliveryEntry,
    written: TaskDeliveryEntry.Written,
    opener: OutputOpener,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val host = opener.host
    val state by host.state.collectAsState()
    val online = rememberOnline(host)
    val scope = rememberCoroutineScope()
    val agent = state.agents.firstOrNull { it.id == written.agentId }?.name ?: written.agentId
    val publishes = rememberPublishingAccount(host, state) != null
    var workflow by remember(entry.taskId) { mutableStateOf<Workflow?>(null) }
    var saved by remember(entry.taskId) { mutableStateOf(false) }
    var asked by remember(entry.taskId) { mutableStateOf(entry.publishAsked != null) }
    var busy by remember(entry.taskId) { mutableStateOf(false) }
    var failure by remember(entry.taskId) { mutableStateOf<String?>(null) }
    LaunchedEffect(entry.taskId, online) {
        if (!online || workflow != null) return@LaunchedEffect
        val view = runCatchingActive { host.client.task(entry.taskId) }.getOrNull() ?: return@LaunchedEffect
        workflow = view.workflow
        if (view.workflowHash.isBlank()) return@LaunchedEffect
        runCatchingActive { host.client.workflows() }.onSuccess { kept ->
            if (kept.any { it.hash == view.workflowHash }) saved = true
        }
    }

    fun act(done: String, block: suspend () -> Unit) {
        if (busy) return
        busy = true
        failure = null
        scope.launch {
            runCatchingActive { block() }
                .onSuccess { opener.toast(done) }
                .onFailure { failure = it.message ?: YuyuStrings.t("Something went wrong") }
            busy = false
        }
    }

    Column(modifier.fillMaxWidth()) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        Text(
            YuyuStrings.tf("%@ wrote this workflow for this task, and it worked:", agent),
            Modifier.padding(top = 11.dp, bottom = 8.dp), style = cardText(14.0, 20.0), color = colors.ink2,
        )
        val steps = workflow
        if (steps != null) {
            WorkflowSteps(steps, written.agentId)
        } else {
            Box(Modifier.fillMaxWidth().height(81.dp).background(colors.subtle, workflowCardShape(14.dp)))
        }
        AnswerRow(Modifier.fillMaxWidth().padding(top = 9.dp)) {
            YuyuButton(
                text = YuyuStrings.t(if (saved) "In my workflows" else "Save as my workflow"),
                onClick = {
                    act(YuyuStrings.t("Saved to your library")) {
                        host.client.saveTaskWorkflow(entry.taskId)
                        saved = true
                    }
                },
                modifier = Modifier.weight(1f),
                style = YuyuButtonStyle.Subtle,
                icon = if (saved) YuyuIcon.Check else YuyuIcon.Bookmark,
                enabled = online && !saved && !busy,
                compact = true,
            )
            if (publishes) {
                YuyuButton(
                    text = YuyuStrings.t("Publish to the Marketplace"),
                    onClick = {
                        act(YuyuStrings.t("Publish request sent")) {
                            host.client.publishTaskWorkflow(entry.taskId)
                            asked = true
                        }
                    },
                    modifier = Modifier.weight(1f),
                    style = YuyuButtonStyle.Subtle,
                    icon = YuyuIcon.Marketplace,
                    enabled = !busy,
                    compact = true,
                )
            }
        }
        val words = failure
        if (publishes && asked) {
            Text(
                YuyuStrings.tf("%@ is making it general first; publishing waits for you in its card.", agent),
                Modifier.padding(top = 8.dp), style = cardText(13.0, 18.0), color = colors.ink3,
            )
        }
        if (words != null) {
            Text(words, Modifier.padding(top = 8.dp), style = cardText(13.0, 18.0), color = colors.dangerStrong)
        }
    }
}
