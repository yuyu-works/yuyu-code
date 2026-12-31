package com.anzhiyu.yuyucode.android.ui.projects

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.sheetProtectedBody
import com.anzhiyu.yuyucode.android.ui.home.formatRelativeClock
import com.anzhiyu.yuyucode.kit.client.CopyStatus
import com.anzhiyu.yuyucode.kit.client.ImportCandidate
import com.anzhiyu.yuyucode.kit.client.discoverSessionImports
import com.anzhiyu.yuyucode.kit.client.reconcile
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import java.time.temporal.WeekFields
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private sealed interface ImportFilter {
    data object All : ImportFilter
    data object Week : ImportFilter
    data class Harness(val id: String) : ImportFilter
}

private fun ImportCandidate.updatedTime(): Long? = updatedAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HostImportSessionsSheet(host: HostModel, onDismiss: () -> Unit) {
    val colors = Palette.colors
    val hostState by host.state.collectAsState()
    val epoch = hostState.onlineEpoch
    val state = rememberImportSheetState(host, epoch)
    val copies = state.copies
    var rows by remember(state) { mutableStateOf(emptyList<ImportCandidate>()) }
    var missing by remember(state) { mutableStateOf(emptyList<ImportCandidate>()) }
    var incomplete by remember(state) { mutableStateOf(false) }
    var loading by remember(state, state.refresh, epoch) { mutableStateOf(true) }
    var failed by remember(state, state.refresh, epoch) { mutableStateOf(false) }
    var filter by remember(state) { mutableStateOf<ImportFilter>(ImportFilter.All) }
    LaunchedEffect(state, epoch, state.refresh, copies != null) {
        if (epoch == null || copies == null || !state.ready) return@LaunchedEffect
        val previous = rows + missing
        val selection = state.selected
        val listing = runCatchingActive { withContext(Dispatchers.Default) { host.client.discoverSessionImports() } }
        if (epoch != host.state.value.onlineEpoch) return@LaunchedEffect
        if (listing.isFailure) {
            failed = true
        } else {
            val fresh = listing.getOrNull()
            if (fresh == null) {
                onDismiss()
                return@LaunchedEffect
            }
            val reconciled = withContext(Dispatchers.Default) { fresh.reconcile(previous, selection, copies) }
            rows = reconciled.rows
            missing = reconciled.unavailable
            state.selected = reconciled.selected
            incomplete = fresh.incomplete
        }
        loading = false
    }

    val ready = state.ready && !loading && !failed && epoch != null
    val visible = remember(rows, missing, state.completed) { (rows + missing).filterNot { it.dedupeKey in state.completed } }
    val unavailable = remember(missing) { missing.mapTo(mutableSetOf()) { it.dedupeKey } }
    val eligible = remember(visible, unavailable) { visible.filter { it.tooLarge != true && it.dedupeKey !in unavailable } }
    val chosen = remember(eligible, state.selected) { eligible.filter { it.dedupeKey in state.selected } }
    val copyStates = remember(visible, copies) {
        visible.mapNotNull { row -> copies?.get(row)?.let { row.dedupeKey to it } }.toMap()
    }
    val retry = remember(eligible, state.errors, copyStates) {
        eligible.filter { it.dedupeKey in state.errors && it.dedupeKey !in copyStates }
    }
    val harnesses = remember(visible) { visible.groupingBy { it.harnessId }.eachCount().entries.sortedByDescending { it.value } }
    val current = filter
    LaunchedEffect(harnesses, current) {
        if (current is ImportFilter.Harness && harnesses.none { it.key == current.id }) filter = ImportFilter.All
    }
    val groups = remember(visible, current) {
        val firstDay = WeekFields.of(Locale.getDefault()).firstDayOfWeek
        val start = LocalDate.now().with(TemporalAdjusters.previousOrSame(firstDay))
            .atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        visible.filter {
            when (current) {
                ImportFilter.All -> true
                ImportFilter.Week -> (it.updatedTime() ?: Long.MIN_VALUE) >= start
                is ImportFilter.Harness -> current.id == it.harnessId
            }
        }.groupBy { it.projectPath.orEmpty() }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!state.running) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
        dragHandle = null,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = 680.dp).navigationBarsPadding()) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuGlassIconButton(YuyuIcon.Close, YuyuStrings.t("Close"), onDismiss, enabled = !state.running)
                Column(Modifier.weight(1f)) {
                    Text(YuyuStrings.t("Import sessions"), color = colors.ink, style = YuyuType.navTitle)
                    Text(hostState.name, color = colors.ink3, style = YuyuType.facts, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                YuyuButton(
                    text = YuyuStrings.t("Refresh"),
                    onClick = state::reload,
                    enabled = epoch != null && !state.running && (!loading || state.storageFailed),
                    compact = true,
                    style = YuyuButtonStyle.Ghost,
                )
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
            LazyColumn(
                modifier = Modifier.fillMaxWidth().weight(1f).sheetProtectedBody().padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                item("intro") {
                    Text(
                        YuyuStrings.t("Sessions you started in a terminal. They go on here; the originals stay."),
                        color = colors.ink2,
                        style = YuyuType.facts,
                        modifier = Modifier.padding(top = 12.dp),
                    )
                }
                if (visible.isNotEmpty()) {
                    item("filters") {
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            ImportChip(YuyuStrings.tf("All %lld", visible.size), current == ImportFilter.All) { filter = ImportFilter.All }
                            for ((id, count) in harnesses) {
                                val harness = ImportFilter.Harness(id)
                                ImportChip(count.toString(), current == harness, id) { filter = harness }
                            }
                            ImportChip(YuyuStrings.t("This week"), current == ImportFilter.Week) { filter = ImportFilter.Week }
                        }
                    }
                }
                item("status") {
                    ImportStatus(
                        state, epoch != null, failed, incomplete, if (ready) retry else emptyList(), showRefresh = false,
                    )
                }
                if (loading && epoch != null && !state.storageFailed) {
                    item("loading") { DotMatrix(size = 16.dp, color = colors.ink3) }
                } else if (ready && visible.isEmpty() && !incomplete && !state.interrupted) {
                    item("empty") {
                        Text(YuyuStrings.t("Nothing left to import from this computer."), color = colors.ink3, style = YuyuType.facts)
                    }
                } else if (ready && visible.isNotEmpty() && groups.isEmpty()) {
                    item("noMatches") { Text(YuyuStrings.t("No matching sessions"), color = colors.ink3, style = YuyuType.facts) }
                }
                groups.forEach { (path, sessions) ->
                    item("group:$path") {
                        val keys = remember(sessions, copyStates, unavailable) {
                            sessions.filter { it.tooLarge != true && it.dedupeKey !in copyStates && it.dedupeKey !in unavailable }
                                .mapTo(mutableSetOf()) { it.dedupeKey }
                        }
                        val all = keys.isNotEmpty() && state.selected.containsAll(keys)
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                hostState.projectName(path),
                                style = YuyuType.section,
                                color = colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            YuyuButton(
                                text = if (all) YuyuStrings.t("Select none") else YuyuStrings.t("Select all"),
                                onClick = { state.selected = if (all) state.selected - keys else state.selected + keys },
                                enabled = ready && keys.isNotEmpty(),
                                style = YuyuButtonStyle.Ghost,
                                compact = true,
                            )
                        }
                    }
                    items(sessions, key = { "session:${it.dedupeKey}" }) { row ->
                        val key = row.dedupeKey
                        val selected = key in state.selected
                        ImportRow(
                            row, selected, key in unavailable, copyStates[key], state.errors[key], hostState.clockOffsetMs, ready,
                        ) { state.selected = if (selected) state.selected - key else state.selected + key }
                    }
                }
            }
            if (state.running || state.selected.isNotEmpty()) {
                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (state.running) {
                        StopImport(state)
                    } else {
                        Text(
                            YuyuStrings.tf("%lld selected", state.selected.size),
                            color = colors.ink3,
                            style = YuyuType.facts,
                            modifier = Modifier.weight(1f),
                        )
                        YuyuButton(
                            text = YuyuStrings.tf("Import %lld", chosen.size),
                            enabled = ready && chosen.isNotEmpty(),
                            onClick = { state.submit(chosen) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ImportChip(label: String, on: Boolean, agent: String? = null, onClick: () -> Unit) {
    val colors = Palette.colors
    Row(
        Modifier.clip(CircleShape).background(if (on) colors.control else colors.selected)
            .semantics { selected = on }.clickable(onClick = onClick).padding(horizontal = 14.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (agent != null) AgentMark(agentId = agent, size = 15.dp)
        Text(label, color = if (on) colors.onFill else colors.ink, style = YuyuType.buttonSmall)
    }
}

@Composable
private fun ImportRow(
    row: ImportCandidate,
    checked: Boolean,
    missing: Boolean,
    copy: CopyStatus?,
    failure: String?,
    clockOffset: Long,
    ready: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val details = buildList {
        row.messageCount?.let { add(YuyuStrings.tf("%lld messages", it)) }
        row.updatedTime()?.let { add(formatRelativeClock(it.toDouble() + clockOffset)) }
        if (row.held == true) add(YuyuStrings.t("Open in a terminal"))
        if (row.earlierVersion == true) add(YuyuStrings.t("Earlier version"))
    }
    val shape = RoundedCornerShape(14.dp)
    Row(
        Modifier.fillMaxWidth().clip(shape).background(if (checked) colors.selected else colors.card)
            .border(0.5.dp, if (checked) colors.control else colors.line, shape).semantics { selected = checked }
            .clickable(enabled = ready && !missing && row.tooLarge != true, onClick = onClick).padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        AgentMark(agentId = row.agentId ?: row.harnessId, size = 21.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                row.title?.takeIf { it.isNotBlank() } ?: row.firstPrompt?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Untitled session"),
                color = colors.ink,
                style = YuyuType.rowTitle,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (details.isNotEmpty()) Text(details.joinToString(" · "), color = colors.ink3, style = YuyuType.tag)
            if (missing) Text(YuyuStrings.t("This session wasn’t found. Refresh before importing it."), color = colors.warning, style = YuyuType.facts)
            if (row.tooLarge == true) Text(YuyuStrings.t("This session’s history is too large to import."), color = colors.warning, style = YuyuType.facts)
            copyNotice(copy)?.let { Text(it, color = colors.warning, style = YuyuType.facts) }
            if (failure != null) Text(importFailure(failure), color = colors.warning, style = YuyuType.facts)
        }
        if (checked) YuyuIconView(icon = YuyuIcon.Check, tint = colors.primaryInk, size = 18.dp)
    }
}
