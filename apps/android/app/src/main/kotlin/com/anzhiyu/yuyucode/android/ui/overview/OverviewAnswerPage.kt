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
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.BatchPermissionTarget
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.RequestAnswerer
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.batchPermissionOptionId
import com.anzhiyu.yuyucode.android.app.executeBatchPermissionAnswers
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.requests.PermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.session.approvalTitle
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.yuyu.asksForAccess
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal data class OverviewAnswerChoices(
    val request: ThreadRequest.Permission,
    val allow: String,
    val deny: String,
    val card: PermissionRequestPresentation,
)

private fun hasLineControl(text: String) =
    text.any { it.isISOControl() || it == '\u2028' || it == '\u2029' }

private fun fitsOverviewLine(text: String): Boolean {
    if (hasLineControl(text) || text.isBlank() || text.contains(" ".repeat(16))) return false
    var width = 0
    var index = 0
    while (index < text.length) {
        val cp = text.codePointAt(index)
        index += Character.charCount(cp)
        if (Character.getType(cp) == Character.FORMAT.toInt()) return false
        width += if (cp in 0x20..0x7e || cp in 0xa0..0x24f) 1 else 2
        if (width > 60) return false
    }
    return true
}

// Check the shape before decoding. A JSON object decoder alone keeps the last duplicate key.
private val readPathOnly = Regex("""\s*\{\s*"file_path"\s*:\s*"(?:[^"\\]++|\\.)*+"\s*\}\s*""")

private fun repeatsReadPath(raw: String, path: String): Boolean {
    if (!readPathOnly.matches(raw)) return false
    val fields = try {
        Json.parseToJsonElement(raw) as? JsonObject
    } catch (_: IllegalArgumentException) {
        null
    }
    return fields?.get("file_path") == JsonPrimitive(path)
}

private val legacySearchTitles = listOf(Regex("Search for '(.+)' in (.+)"), Regex("在 (.+) 里搜索 '(.+)'"))

private fun overviewAnswerCard(request: ThreadRequest.Permission): PermissionRequestPresentation? {
    val tool = request.tool
    val raw = tool.rawInput
    if (tool.locations.any { hasLineControl(it.path) }) return null
    val card = buildPermissionRequestPresentation(request)
    // Claude formats the object across lines. Only the decoded path is the request text.
    if (tool.toolKind == ToolEntry.Kind.READ && raw != null && tool.locations.isNotEmpty()) {
        val path = tool.locations.singleOrNull()?.path ?: return null
        if (!repeatsReadPath(raw, path)) return null
        return card.copy(inputText = null)
    }
    if (raw != null && hasLineControl(raw)) return null
    if (tool.toolKind == ToolEntry.Kind.SEARCH && raw.isNullOrBlank()) {
        // Older Codex hosts supplied the query and scope only in the original title.
        val title = tool.title
        val shown = tool.approvalTitle()
        if (raw != null || tool.locations.isNotEmpty() || !fitsOverviewLine(title) ||
            title.contains('…') || title.contains("...") || title != shown
        ) return null
        val search = legacySearchTitles.firstNotNullOfOrNull { it.matchEntire(title) } ?: return null
        if (search.groupValues.drop(1).any { it.isBlank() }) return null
        return card.copy(toolName = shown, toolLineForLayout = title, agentWords = emptyList())
    }
    return card
}

/** Only the Overview menu and its confirmation use these stricter limits. */
internal fun overviewAnswerChoices(entry: WaitingRequestEntry, filter: String?): OverviewAnswerChoices? {
    if (entry.sessionId.isNullOrBlank() || (filter != null && entry.host.id != filter) ||
        entry.hostState.linkVisual != HostLinkVisual.Online
    ) return null
    val session = (entry.needItem.kind as? NeedItem.Kind.Session)?.summary ?: return null
    if (session.origin == SessionOrigin.ROUTINE || session.isBotWork || session.isBotMain || session.bot != null) return null
    val request = entry.request as? ThreadRequest.Permission ?: return null
    val tool = request.tool
    val permission = request.permission
    if (tool.permission != permission || permission.requestId.isBlank() || tool.id.isBlank() ||
        tool.permissionResult != null || tool.question != null || permission.questions != null ||
        permission.plan != null || tool.planVersion != null || permission.elicitation != null || tool.elicitation != null ||
        tool.content.isNotEmpty() || tool.commandInput != null || permission.commandPreview != null ||
        !tool.description.isNullOrEmpty() || !tool.label.isNullOrEmpty() || !permission.reason.isNullOrEmpty() ||
        permission.risky == true || permission.mustAsk == true || !permission.clippedDetails.isNullOrEmpty() ||
        (permission.risk != null && permission.risk != PermissionRisk.SAFE) || tool.asksForAccess ||
        permission.options.distinctBy { it.id }.size != permission.options.size
    ) return null
    val card = overviewAnswerCard(request) ?: return null
    val line = card.targetText ?: card.toolLineForLayout ?: card.line
    if (!card.fitsOneLine || card.omittedInput != null || !fitsOverviewLine(line)) return null
    if (permission.risk == null) {
        if (tool.toolKind == ToolEntry.Kind.DELETE) return null
        if (tool.toolKind == ToolEntry.Kind.EXECUTE && listOf(
                "rm -rf", "rm -r ", "git push --force", "git push -f", "git reset --hard", "sudo ", "mkfs", "dd if=",
            ).any { line.contains(it, ignoreCase = true) }
        ) return null
    }
    val allow = batchPermissionOptionId(permission, true) ?: return null
    val deny = batchPermissionOptionId(permission, false) ?: return null
    return OverviewAnswerChoices(request, allow, deny, card)
}

internal class OverviewAnswerBatch private constructor(
    val rows: List<WaitingRequestEntry>,
    val cards: Map<String, PermissionRequestPresentation>,
    private val targets: Map<String, BatchPermissionTarget>,
) {
    companion object {
        fun open(
            entries: List<WaitingRequestEntry>,
            filter: String?,
            current: (WaitingRequestEntry) -> WaitingRequestEntry?,
            connection: (HostModel) -> Any?,
            answerer: (HostModel) -> RequestAnswerer = { it.answers },
        ): OverviewAnswerBatch? {
            val cards = mutableMapOf<String, PermissionRequestPresentation>()
            val targets = linkedMapOf<String, BatchPermissionTarget>()
            val rows = scopeWaitingEntries(entries, filter).filter { entry ->
                val session = entry.sessionId ?: return@filter false
                val choices = overviewAnswerChoices(entry, filter) ?: return@filter false
                val link = connection(entry.host) ?: return@filter false
                if (entry.id in targets) return@filter false
                cards[entry.id] = choices.card
                targets[entry.id] = BatchPermissionTarget(
                    entry.id, session, choices.request, answerer(entry.host),
                    connected = { connection(entry.host) === link },
                    stillEligible = { live ->
                        val now = current(entry)
                        now != null && now.host === entry.host && now.sessionId == session && now.request == live &&
                            overviewAnswerChoices(now, filter) == choices
                    },
                )
                true
            }
            return if (rows.size >= 2) OverviewAnswerBatch(rows, cards, targets) else null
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

    var problems by mutableStateOf(emptyMap<String, String>())
        private set
    var finished by mutableStateOf(emptySet<String>())
        private set

    @Volatile private var closed = false

    fun invalidate() {
        closed = true
        selected = emptySet()
        pending = null
    }

    fun toggle(id: String) {
        if (!closed && !busy && pending == null && id !in finished && id in targets) {
            selected = if (id in selected) selected - id else selected + id
        }
    }

    fun ask(allow: Boolean) {
        if (!closed && !busy && pending == null && selected.isNotEmpty()) pending = allow
    }

    fun cancel() { pending = null }

    suspend fun confirm(verify: suspend () -> Boolean) {
        val allow = pending ?: return
        pending = null
        busy = true
        try {
            val picked = selected.map {
                val target = targets.getValue(it)
                target.copy(connected = { !closed && target.connected?.invoke() == true })
            }
            val dispatch = executeBatchPermissionAnswers(picked, allow, verify)
            if (closed || !dispatch.verified) return
            val sent = dispatch.dispatchedIds.count { it !in dispatch.failedIds }
            val failed = dispatch.failedIds.size
            val gone = dispatch.goneIds.size
            val issues = problems.toMutableMap()
            val retry = mutableSetOf<String>()
            for (target in picked) {
                val id = target.entryId
                issues.remove(id)
                val failure = dispatch.failedIds[id]
                if (failure != null) {
                    issues[id] = failure.ifBlank { YuyuStrings.t("Couldn't send your answer") }
                    retry.add(id)
                } else if (id !in dispatch.dispatchedIds && id !in dispatch.goneIds) {
                    issues[id] = YuyuStrings.t(if (target.connected?.invoke() == false) "Computer is offline"
                        else "This request changed. Review it and confirm again.")
                }
            }
            problems = issues
            finished = finished + (selected - retry)
            selected = retry
            result = Summary(allow, sent, gone, picked.size - sent - failed - gone, failed)
        } finally {
            busy = false
        }
    }
}

@Composable
internal fun OverviewAnswerPage(page: OverviewAnswerBatch, submit: () -> Unit, close: () -> Unit) {
    val colors = Palette.colors
    BackHandler { if (!page.busy) close() }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(YuyuStrings.t("Answer together…"), Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink)
            TextButton(onClick = close, enabled = !page.busy) { Text(YuyuStrings.t("Done")) }
        }
        page.result?.let { result ->
            val text = buildList {
                add(YuyuStrings.tf(if (result.allow) "Allowed %lld" else "Denied %lld", result.sent))
                if (result.gone > 0) add(YuyuStrings.tf("%lld already handled", result.gone))
                if (result.skipped > 0) add(YuyuStrings.tf("%lld skipped", result.skipped))
                if (result.failed > 0) add(YuyuStrings.tf("%lld failed", result.failed))
            }.joinToString(" · ")
            Text(text, Modifier.padding(14.dp), style = YuyuType.facts, color = colors.ink)
        }
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(page.rows.filter { it.id !in page.finished || it.id in page.problems }, key = { it.id }) { entry ->
                val checked = entry.id in page.selected
                val shape = RoundedCornerShape(15.dp)
                var expanded by remember { mutableStateOf(false) }
                val card = page.cards.getValue(entry.id)
                val lines = if (expanded) Int.MAX_VALUE else 2
                Row(
                    Modifier.fillMaxWidth().clip(shape).background(colors.card).border(0.5.dp, colors.line, shape)
                        .padding(horizontal = 13.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        Modifier.weight(1f).toggleable(checked, enabled = !page.busy && entry.id !in page.finished, role = Role.Checkbox) {
                            page.toggle(entry.id)
                        },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Checkbox(checked = checked, enabled = !page.busy && entry.id !in page.finished, onCheckedChange = null)
                        Column {
                            Text(entry.needItem.title, style = YuyuType.rowTitle, color = colors.ink,
                                maxLines = lines, overflow = TextOverflow.Ellipsis)
                            Text(entry.hostState.name, style = YuyuType.facts, color = colors.ink2)
                            Text(card.headline, style = YuyuType.facts, color = colors.ink,
                                maxLines = lines, overflow = TextOverflow.Ellipsis)
                            page.problems[entry.id]?.let { reason ->
                                Text(reason, style = YuyuType.facts, color = colors.danger)
                            }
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
                TextButton(onClick = submit) { Text(YuyuStrings.t(if (allow) "Allow once" else "Deny")) }
            },
        )
    }
}
