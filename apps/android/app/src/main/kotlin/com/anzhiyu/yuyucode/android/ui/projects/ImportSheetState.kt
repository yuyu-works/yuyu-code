package com.anzhiyu.yuyucode.android.ui.projects

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.kit.client.CopySnapshot
import com.anzhiyu.yuyucode.kit.client.CopyStatus
import com.anzhiyu.yuyucode.kit.client.ImportCandidate
import com.anzhiyu.yuyucode.kit.client.SessionCopyHistory
import com.anzhiyu.yuyucode.kit.client.runSessionImports
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

@Composable
internal fun rememberImportSheetState(host: HostModel, epoch: Long?, project: String? = null): ImportSheetState {
    val scope = rememberCoroutineScope()
    val state = remember(host, project) { ImportSheetState(host, project, scope) }
    DisposableEffect(state) { onDispose { state.leave() } }
    LaunchedEffect(state, epoch, state.refresh) { state.sync(epoch) }
    return state
}

internal class ImportSheetState(
    private val host: HostModel,
    private val project: String?,
    private val scope: CoroutineScope,
) {
    private val history = host.app?.deviceCache?.folder?.let { SessionCopyHistory(it, host.id) }
    private var sending: Job? = null
    private var generation = 0
    private var connection by mutableStateOf<Long?>(null)
    var copies by mutableStateOf<CopySnapshot?>(null)
        private set
    var selected by mutableStateOf(emptySet<String>())
    var errors by mutableStateOf(emptyMap<String, String>())
        private set
    var completed by mutableStateOf(emptySet<String>())
        private set
    var refresh by mutableStateOf(0)
        private set
    var storageFailed by mutableStateOf(false)
        private set
    var interrupted by mutableStateOf(false)
        private set
    var running by mutableStateOf(false)
        private set
    var stopping by mutableStateOf(false)
        private set
    var imported by mutableStateOf(0)
        private set
    var total by mutableStateOf(0)
        private set

    val ready get() = !running && copies != null && connection != null && connection == host.state.value.onlineEpoch

    fun leave() {
        generation++
        sending?.cancel()
    }

    suspend fun sync(epoch: Long?) {
        leave()
        if (running) {
            interrupted = true
            running = false
            stopping = false
        }
        connection = epoch
        copies = null
        storageFailed = false
        if (epoch != null) readHistory()
    }

    private suspend fun readHistory() {
        copies = runCatchingActive { requireNotNull(history).read() }.getOrNull()
        storageFailed = copies == null
    }

    fun reload() {
        if (!running) {
            copies = null
            refresh++
        }
    }

    fun stop() {
        stopping = true
    }

    fun submit(chosen: List<ImportCandidate>, onDone: (Int, Boolean) -> Unit = { _, _ -> }) {
        if (!ready || chosen.isEmpty() || history == null) return
        val expected = copies ?: return
        val visit = generation
        val epoch = connection
        fun current() = generation == visit && epoch == host.state.value.onlineEpoch
        running = true
        stopping = false
        interrupted = false
        imported = 0
        total = chosen.size
        sending = scope.launch {
            val result = runCatchingActive {
                host.client.runSessionImports(
                    chosen, history, projectOnly = project != null, expectedCopies = expected,
                    stop = { stopping }, current = ::current, progress = { if (current()) imported = it },
                )
            }.getOrNull()
            if (!current()) return@launch
            if (result != null) {
                completed = completed + result.imported
                errors = errors - result.imported + result.errors
                selected = selected - result.imported
                if (result.imported.isNotEmpty()) host.scheduleRefresh()
            }
            if (result == null) {
                copies = null
                storageFailed = true
            } else {
                readHistory()
            }
            if (!current()) return@launch
            if (result == null || result.interrupted || storageFailed) {
                interrupted = true
                // Even if the original is still listed, its copy may have succeeded.
                selected = selected - chosen.filter { it.held == true }.map { it.dedupeKey }.toSet()
            } else {
                val failed = chosen.filter { it.dedupeKey in result.errors }
                selected = selected - failed.filter { project == null || copies?.get(it) != null }.map { it.dedupeKey }.toSet()
            }
            running = false
            stopping = false
            if (interrupted && !storageFailed) reload()
            onDone(imported, !interrupted && imported == total)
        }
    }
}

internal fun copyNotice(status: CopyStatus?): String? = when (status) {
    CopyStatus.CONFIRMED -> YuyuStrings.t("A copy was imported. Select this session individually to import it again.")
    CopyStatus.POSSIBLE -> YuyuStrings.t("A copy may already exist. Check your session list first.")
    null -> null
}

internal fun importFailure(code: String): String = when (code) {
    "cwd_missing" -> YuyuStrings.t("Restore the missing working folder first.")
    "held_outside" -> YuyuStrings.t("Close the session in the other tool and try again.")
    "unregistered_config_dir" -> YuyuStrings.t("Add an agent for this configuration folder on the computer first.")
    "not_found" -> YuyuStrings.t("The original session couldn’t be found. Refresh the list.")
    "busy" -> YuyuStrings.t("This session is busy. Try again later.")
    "agent_unavailable" -> YuyuStrings.t("The agent is unavailable. Check its setup on the computer.")
    "invalid_params" -> YuyuStrings.t("The session details are invalid. Refresh and try again.")
    else -> YuyuStrings.t("The computer couldn’t import this session. Try again later.")
}

@Composable
internal fun ImportStatus(
    state: ImportSheetState,
    online: Boolean,
    failed: Boolean = false,
    incomplete: Boolean = false,
    retry: List<ImportCandidate> = emptyList(),
    showRefresh: Boolean = true,
) {
    val colors = Palette.colors
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (!online) Text(YuyuStrings.t("Offline"), color = colors.ink3, style = YuyuType.facts)
        if (state.interrupted) {
            Text(YuyuStrings.t("It’s unclear which sessions were imported. Check before continuing."), color = colors.warning, style = YuyuType.facts)
        } else if (!state.running && state.total > 0) {
            Text(YuyuStrings.tf("%lld of %lld imported", state.imported, state.total), color = colors.ink2, style = YuyuType.facts)
        }
        if (incomplete) {
            Text(YuyuStrings.t("Some sessions couldn’t be read. The list may be incomplete."), color = colors.warning, style = YuyuType.facts)
        }
        if (failed) Text(YuyuStrings.t("Couldn’t read the session list."), color = colors.warning, style = YuyuType.facts)
        if (state.storageFailed) {
            Text(YuyuStrings.t("Copy history is unavailable on this device. Refresh before importing."), color = colors.warning, style = YuyuType.facts)
        }
        if (showRefresh && online && !state.running && (failed || incomplete || state.storageFailed || state.interrupted)) {
            YuyuButton(text = YuyuStrings.t("Refresh"), onClick = state::reload, compact = true, style = YuyuButtonStyle.Subtle)
        }
        if (state.ready && !failed && retry.isNotEmpty()) {
            YuyuButton(
                text = YuyuStrings.t("Retry failed imports"),
                onClick = { state.submit(retry) },
                style = YuyuButtonStyle.Subtle,
                compact = true,
            )
        }
    }
}

@Composable
internal fun StopImport(state: ImportSheetState) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            YuyuStrings.tf("%lld of %lld imported", state.imported, state.total),
            color = Palette.colors.ink2,
            style = YuyuType.facts,
            modifier = Modifier.weight(1f),
        )
        YuyuButton(
            text = if (state.stopping) YuyuStrings.t("Stopping after this batch…") else YuyuStrings.t("Stop after this batch"),
            onClick = state::stop,
            enabled = !state.stopping,
            maxLines = 2,
            compact = true,
            modifier = Modifier.weight(1.4f),
        )
    }
}
