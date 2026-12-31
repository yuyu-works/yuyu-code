package com.anzhiyu.yuyucode.android.ui.overview

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.BatchPermissionTarget
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.RequestAnswerer
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.batchPermissionAnswerSpec
import com.anzhiyu.yuyucode.android.app.executeBatchPermissionAnswers
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent

internal class OverviewAnswerBatch private constructor(
    val rows: List<WaitingRequestEntry>,
    private val targets: Map<String, BatchPermissionTarget>,
) {
    companion object {
        fun open(
            entries: List<WaitingRequestEntry>,
            connection: (HostModel) -> Any?,
            answerer: (HostModel) -> RequestAnswerer = { it.answers },
        ): OverviewAnswerBatch? {
            val targets = linkedMapOf<String, BatchPermissionTarget>()
            val rows = entries.filter { entry ->
                val session = entry.sessionId ?: return@filter false
                val request = entry.request as? ThreadRequest.Permission ?: return@filter false
                if (entry.hostState.linkVisual != HostLinkVisual.Online || !isInboxEntryBatchEligible(entry) ||
                    request.tool.permissionResult != null || request.tool.content.any { it is ToolContent.Diff } ||
                    batchPermissionAnswerSpec(request.permission, true) == null
                ) return@filter false
                val link = connection(entry.host) ?: return@filter false
                if (entry.id in targets) return@filter false
                targets[entry.id] = BatchPermissionTarget(
                    entry.id, session, request, answerer(entry.host),
                    connected = { connection(entry.host) === link },
                )
                true
            }
            return if (rows.size >= 2) OverviewAnswerBatch(rows, targets) else null
        }
    }

    data class Summary(val allow: Boolean, val sent: Int, val gone: Int, val skipped: Int, val failed: Int)

    var selected by mutableStateOf(emptySet<String>())
        private set
    var pending by mutableStateOf<Boolean?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var result by mutableStateOf<Summary?>(null)
        private set

    fun toggle(id: String) {
        if (!busy && pending == null && result == null && id in targets) {
            selected = if (id in selected) selected - id else selected + id
        }
    }

    fun ask(allow: Boolean) {
        if (!busy && pending == null && result == null && selected.isNotEmpty()) pending = allow
    }

    fun cancel() { pending = null }

    suspend fun confirm(verify: suspend () -> Boolean) {
        val allow = pending ?: return
        pending = null
        busy = true
        try {
            val picked = selected.map { targets.getValue(it) }
            val dispatch = executeBatchPermissionAnswers(picked, allow, verify)
            if (!dispatch.verified) return
            val sent = dispatch.dispatchedIds.count { it !in dispatch.failedIds }
            val failed = dispatch.failedIds.size
            val gone = dispatch.goneIds.size
            result = Summary(allow, sent, gone, picked.size - sent - failed - gone, failed)
        } finally {
            busy = false
        }
    }
}

@Composable
internal fun OverviewAnswerPage(app: AppModel, page: OverviewAnswerBatch, close: () -> Unit) {
    val colors = Palette.colors
    BackHandler { if (!page.busy) close() }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(YuyuStrings.t("Answer together…"), Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink)
            TextButton(onClick = close, enabled = !page.busy) { Text(YuyuStrings.t("Done")) }
        }
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(page.rows, key = { it.id }) { entry ->
                val checked = entry.id in page.selected
                val shape = RoundedCornerShape(15.dp)
                var expanded by remember { mutableStateOf(false) }
                val card = buildPermissionRequestPresentation(entry.request as ThreadRequest.Permission)
                val lines = if (expanded) Int.MAX_VALUE else 2
                Row(
                    Modifier.fillMaxWidth().clip(shape).background(colors.card).border(0.5.dp, colors.line, shape)
                        .padding(horizontal = 13.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        Modifier.weight(1f).toggleable(checked, enabled = !page.busy, role = Role.Checkbox) {
                            page.toggle(entry.id)
                        },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Checkbox(checked = checked, enabled = !page.busy, onCheckedChange = null)
                        Column {
                            Text(entry.needItem.title, style = YuyuType.rowTitle, color = colors.ink,
                                maxLines = lines, overflow = TextOverflow.Ellipsis)
                            Text(entry.hostState.name, style = YuyuType.facts, color = colors.ink2)
                            Text(card.headline, style = YuyuType.facts, color = colors.ink,
                                maxLines = lines, overflow = TextOverflow.Ellipsis)
                            if (expanded) for (words in card.agentWords) {
                                Text(words, style = YuyuType.facts, color = colors.ink2)
                            }
                        }
                    }
                    TextButton(onClick = { expanded = !expanded }) {
                        Text(YuyuStrings.t(if (expanded) "Collapse" else "Expand"))
                    }
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.Center) {
            if (page.busy) {
                CircularProgressIndicator()
            } else {
                for (allow in listOf(false, true)) {
                    TextButton(
                        onClick = { page.ask(allow) }, enabled = page.selected.isNotEmpty(), modifier = Modifier.weight(1f),
                    ) {
                        Text(
                            YuyuStrings.t(if (allow) "Allow once" else "Deny"),
                            color = if (page.selected.isEmpty()) colors.ink2 else if (allow) colors.primaryInk else colors.danger,
                        )
                    }
                }
            }
        }
    }
    page.pending?.let { allow ->
        AlertDialog(
            onDismissRequest = page::cancel,
            title = { Text(YuyuStrings.tf(
                if (allow) "Allow %lld safe requests once?" else "Deny %lld safe requests?", page.selected.size,
            )) },
            dismissButton = { TextButton(onClick = page::cancel) { Text(YuyuStrings.t("Cancel")) } },
            confirmButton = {
                TextButton(onClick = {
                    app.launchPersistentAction {
                        page.confirm { app.lock.mayAllow() }
                        if (page.result != null) {
                            page.rows.filter { it.id in page.selected }.forEach { entry ->
                                entry.sessionId?.let { app.requests.rereadSession(entry.host, it) }
                            }
                        }
                    }
                }) { Text(YuyuStrings.t(if (allow) "Allow once" else "Deny")) }
            },
        )
    }
    page.result?.let { result ->
        val text = buildList {
            add(YuyuStrings.tf(if (result.allow) "Allowed %lld" else "Denied %lld", result.sent))
            if (result.gone > 0) add(YuyuStrings.tf("%lld already handled", result.gone))
            if (result.skipped > 0) add(YuyuStrings.tf("%lld skipped", result.skipped))
            if (result.failed > 0) add(YuyuStrings.tf("%lld failed", result.failed))
        }.joinToString(" · ")
        AlertDialog(
            onDismissRequest = close, title = { Text(text) },
            confirmButton = { TextButton(onClick = close) { Text(YuyuStrings.t("OK")) } },
        )
    }
}
