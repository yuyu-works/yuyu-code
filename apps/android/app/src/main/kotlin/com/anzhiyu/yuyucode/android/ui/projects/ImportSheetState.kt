package com.anzhiyu.yuyucode.android.ui.projects

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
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
import com.anzhiyu.yuyucode.kit.client.*
import kotlinx.coroutines.*

@Composable
internal fun rememberImportSheetState(host: HostModel, epoch: Long?, project: String? = null): ImportSheetState {
    val scope = rememberCoroutineScope()
    val state = remember(host, project, host.currentKnownHost.accountId) { ImportSheetState(host, project, scope) }
    DisposableEffect(state) { onDispose { state.leave() } }
    LaunchedEffect(state, epoch, state.refresh) { state.sync(epoch) }
    return state
}

internal class ImportSheetState(
    private val host: HostModel,
    private val project: String?,
    private val scope: CoroutineScope,
) {
    private val history = host.app?.drafts?.let { SessionCopyHistory(it, host.id, host.currentKnownHost.accountId) }
    private var sending by mutableStateOf<Job?>(null)
    private var connection by mutableStateOf<Long?>(null)
    var copies by mutableStateOf<CopySnapshot?>(null)
        private set
    var selected by mutableStateOf(emptySet<String>())
    var errors by mutableStateOf(emptyMap<String, ImportFailure>())
        private set
    var completed by mutableStateOf(emptySet<String>())
        private set
    var refresh by mutableStateOf(0)
        private set
    var storageFailed by mutableStateOf(false)
        private set
    var interrupted by mutableStateOf(false)
        private set
    val running get() = sending != null
    var imported by mutableStateOf(0)
        private set
    var total by mutableStateOf(0)
        private set

    val progress get() = YuyuStrings.tf("%lld of %lld imported", imported, total)
    val ready get() = !running && connection != null && connection == host.state.value.onlineEpoch

    fun leave() {
        if (running) interrupted = true
        sending?.cancel()
        sending = null
    }

    suspend fun sync(epoch: Long?) {
        leave()
        connection = epoch
        copies = null
        storageFailed = false
        if (epoch != null) readHistory()
    }

    private suspend fun readHistory() {
        copies = runCatchingActive { history?.read() }.getOrNull()
        storageFailed = copies == null
    }

    fun reload() {
        if (!running) {
            copies = null
            refresh++
        }
    }

    fun stop() {
        leave()
        if (imported > 0) host.scheduleRefresh()
        reload()
    }

    fun submit(chosen: List<ImportCandidate>, onDone: (Int, Boolean) -> Unit = { _, _ -> }) {
        val expected = copies
        if (!ready || chosen.isEmpty() || (expected == null && chosen.any { it.held == true })) return
        val epoch = connection
        selected = emptySet()
        errors = errors - chosen.map { it.dedupeKey }.toSet()
        interrupted = false
        imported = 0
        total = chosen.size
        sending = scope.launch(start = CoroutineStart.LAZY) {
            val job = coroutineContext.job
            fun current() = sending === job && epoch == host.state.value.onlineEpoch
            val result = runCatchingActive {
                host.client.runSessionImports(chosen, history, project != null, expected, ::current) { done, failures ->
                    if (current()) {
                        completed += done
                        errors += failures
                        imported = done.size
                    }
                }
            }.getOrNull()
            if (!current()) return@launch
            if (imported > 0) host.scheduleRefresh()
            interrupted = result?.interrupted != false
            if (!interrupted && chosen.any { it.held == true }) readHistory()
            if (!current()) return@launch
            sending = null
            if (interrupted) reload()
            onDone(imported, !interrupted && imported == total)
        }
        sending?.start()
    }
}

internal fun copyNotice(status: CopyStatus?): String? = when (status) {
    CopyStatus.CONFIRMED -> YuyuStrings.t("A copy was imported. Select this session individually to import it again.")
    CopyStatus.POSSIBLE -> YuyuStrings.t("A copy may already exist. Check your session list first.")
    null -> null
}

internal fun importFailure(failure: ImportFailure): String = when (failure.code) {
    "cwd_missing" -> YuyuStrings.t("Restore the missing working folder first.")
    "held_outside" -> YuyuStrings.t("Close the session in the other tool and try again.")
    "unregistered_config_dir" -> YuyuStrings.t("Add an agent for this configuration folder on the computer first.")
    "not_found" -> YuyuStrings.t("The original session couldn’t be found. Refresh the list.")
    "busy" -> YuyuStrings.t("This session is busy. Try again later.")
    "agent_unavailable" -> YuyuStrings.t("The agent is unavailable. Check its setup on the computer.")
    "invalid_params" -> YuyuStrings.t("The session details are invalid. Refresh and try again.")
    else -> failure.detail ?: YuyuStrings.t("The computer couldn’t import this session. Try again later.")
}

@Composable
internal fun ImportStatus(
    state: ImportSheetState,
    online: Boolean,
    failed: Boolean = false,
    incomplete: Boolean = false,
    showRefresh: Boolean = true,
) {
    val colors = Palette.colors
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (!online) Text(YuyuStrings.t("Offline"), color = colors.ink3, style = YuyuType.facts)
        if (state.interrupted) {
            Text(YuyuStrings.t("It’s unclear which sessions were imported. Check before continuing."), color = colors.warning, style = YuyuType.facts)
        }
        if (!state.running && state.total > 0) {
            Text(state.progress, color = colors.ink2, style = YuyuType.facts)
        }
        if (incomplete) {
            Text(YuyuStrings.t("Some sessions couldn’t be read. The list may be incomplete."), color = colors.warning, style = YuyuType.facts)
        }
        if (failed) Text(YuyuStrings.t("Couldn’t read the session list."), color = colors.warning, style = YuyuType.facts)
        if (state.storageFailed) {
            Text(YuyuStrings.t("Copy history is unavailable. Refresh to import copies."), color = colors.warning, style = YuyuType.facts)
        }
        if (showRefresh && online && !state.running && (failed || incomplete || state.storageFailed || state.interrupted)) {
            YuyuButton(text = YuyuStrings.t("Refresh"), onClick = state::reload, compact = true, style = YuyuButtonStyle.Subtle)
        }
    }
}

@Composable
internal fun StopImport(state: ImportSheetState) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(state.progress, color = Palette.colors.ink2, style = YuyuType.facts, modifier = Modifier.weight(1f))
        YuyuButton(YuyuStrings.t("Stop"), state::stop, compact = true)
    }
}
