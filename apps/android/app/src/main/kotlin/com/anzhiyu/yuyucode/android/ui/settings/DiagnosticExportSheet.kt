package com.anzhiyu.yuyucode.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import coil.request.CachePolicy
import coil.request.ImageRequest
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import com.anzhiyu.yuyucode.android.system.DiagnosticText
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.composer.formatAttachmentSize
import com.anzhiyu.yuyucode.android.ui.hosts.shareOrOpenExportedFile
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.client.buildReport
import com.anzhiyu.yuyucode.kit.model.ReportRange
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File

/** Export is independent of submission. Choosing a computer never sends the phone's description to it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DiagnosticExportSheet(
    app: AppModel,
    owner: YuyuAccount.ReportOwner,
    online: List<Pair<HostModel, HostUiState>>,
    initialHost: HostModel?,
    initialRange: ReportRange,
    description: String,
    packPhone: () -> ByteArray,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val language = LocalLanguageVersion.current
    var chosen by remember { mutableStateOf(listOfNotNull(initialHost)) }
    var range by remember { mutableStateOf(initialRange) }
    var request by remember { mutableStateOf<List<HostModel>?>(null) }
    var files by remember { mutableStateOf<List<DiagnosticExport.Item>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var sharing by remember { mutableStateOf(false) }
    val share = remember { Channel<Set<DiagnosticExport.Item>>(Channel.RENDEZVOUS) }

    LaunchedEffect(request) {
        val targets = request ?: return@LaunchedEffect
        fun current(): Boolean = !app.lock.locked.value && app.account.reportOwners.value === owner &&
            targets.all { target -> app.state.value.hosts.any { it === target } }

        var snapshot: DiagnosticExport? = null
        var preparing: HostModel? = null
        try {
            if (!current()) return@LaunchedEffect onDismiss()
            val review = withContext(Dispatchers.IO) {
                DiagnosticExport(context.serverCacheDir).also {
                    snapshot = it
                    it.addPhone(packPhone(), DiagnosticText.masked(description.trim()))
                }
            }
            for ((index, host) in targets.withIndex()) {
                ensureActive()
                if (!current()) return@LaunchedEffect onDismiss()
                preparing = host
                check(host.state.value.linkVisual == HostLinkVisual.Online)
                val note = YuyuStrings.t("Computer logs for a phone report")
                val selectedRange = range
                withContext(Dispatchers.IO) {
                    check(current())
                    val report = host.client.buildReport(description = note, range = selectedRange, extras = emptyList())
                    ensureActive()
                    check(current())
                    review.addComputer(index + 1, report.zip)
                }
            }
            if (!current()) return@LaunchedEffect onDismiss()
            files = review.files
            // Keep the staging directory until the in-flight share has stopped using it.
            while (true) {
                val selected = share.receive()
                if (!current()) return@LaunchedEffect onDismiss()
                sharing = true
                error = null
                var unsent: File? = null
                try {
                    val archive = withContext(Dispatchers.IO) { review.export(selected).also { unsent = it } }
                    if (!current()) return@LaunchedEffect onDismiss()
                    shareOrOpenExportedFile(context, archive, "application/zip")
                    unsent = null
                    return@LaunchedEffect onDismiss()
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (_: Exception) {
                    error = YuyuStrings.t("Couldn't share file")
                } finally {
                    sharing = false
                    withContext(NonCancellable + Dispatchers.IO) { unsent?.delete() }
                }
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            error = YuyuStrings.tf("%@ couldn't pack its logs.", preparing?.state?.value?.name ?: YuyuStrings.t("This device"))
            request = null
        } finally {
            withContext(NonCancellable + Dispatchers.IO) { snapshot?.close() }
        }
    }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 16.dp, vertical = 8.dp)) {
            val targets = request
            val entries = files
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    YuyuStrings.t("Share diagnostic report"), style = YuyuType.navTitle,
                    color = Palette.colors.ink, modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onDismiss) { Text(YuyuStrings.t("Cancel")) }
            }
            error?.let { Text(it, color = Palette.colors.dangerStrong, style = YuyuType.facts) }
            when {
                targets == null -> {
                    val available = online.map { it.first }
                    val all = (available + chosen).distinct()
                    LazyColumn(Modifier.weight(1f, fill = false)) {
                        if (all.isNotEmpty()) {
                            item { Text(YuyuStrings.t("Computers"), style = YuyuType.section, color = Palette.colors.ink2) }
                            items(all) { host ->
                                SettingsToggleRow(
                                    title = host.state.collectAsState().value.name,
                                    subtitle = if (host in available) null else YuyuStrings.t("Not connected"),
                                    checked = host in chosen,
                                    onCheckedChange = { enabled -> chosen = if (enabled) chosen + host else chosen - host },
                                )
                            }
                        }
                        if (chosen.isNotEmpty()) {
                            item {
                                SettingsGroupSection(header = YuyuStrings.t("Computer log time range"), contentPadding = PaddingValues(10.dp)) {
                                    YuyuSegmentedControl(
                                        options = listOf(
                                            ReportRange.HOUR to YuyuStrings.t("Last hour"),
                                            ReportRange.TODAY to YuyuStrings.t("Today"),
                                            ReportRange.TWO_DAYS to YuyuStrings.t("Two days"),
                                        ),
                                        selected = range,
                                        onSelect = { range = it },
                                        modifier = Modifier.fillMaxWidth(),
                                    )
                                }
                            }
                        }
                    }
                    YuyuButton(
                        text = YuyuStrings.t("Build diagnostic package"),
                        enabled = available.containsAll(chosen),
                        onClick = {
                            error = null
                            request = chosen
                        },
                        modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                    )
                }
                entries == null -> Text(YuyuStrings.t("Building diagnostic package…"), color = Palette.colors.ink2)
                else -> DiagnosticFiles(
                    files = entries, hosts = targets, sharing = sharing,
                    onBack = {
                        request = null
                        files = null
                        error = null
                    },
                    onShare = { share.trySend(it) },
                )
            }
        }
    }
}

@Composable
private fun ColumnScope.DiagnosticFiles(
    files: List<DiagnosticExport.Item>,
    hosts: List<HostModel>,
    sharing: Boolean,
    onBack: () -> Unit,
    onShare: (Set<DiagnosticExport.Item>) -> Unit,
) {
    val colors = Palette.colors
    var selected by remember(files) { mutableStateOf(files.toSet()) }
    var preview by remember { mutableStateOf<DiagnosticExport.Item?>(null) }
    val opened = preview
    if (opened != null) {
        Text(opened.name, style = YuyuType.rowTitle, color = colors.ink)
        key(opened) { DiagnosticPreview(opened) }
        YuyuButton(text = YuyuStrings.t("Done"), onClick = { preview = null }, modifier = Modifier.fillMaxWidth())
        return
    }
    Text(YuyuStrings.t("Tap a file to preview it. Only selected files will be shared."), style = YuyuType.facts, color = colors.ink2)
    val groups = remember(files) { files.groupBy { it.computer } }
    LazyColumn(Modifier.weight(1f, fill = false)) {
        groups.forEach { (number, group) ->
            item {
                val title = if (number == 0) YuyuStrings.t("This device") else hosts[number - 1].state.collectAsState().value.name
                Text(title, style = YuyuType.section, color = colors.ink2, modifier = Modifier.padding(top = 14.dp))
            }
            items(group) { item ->
                SettingsItemRow(
                    title = item.name, subtitle = formatAttachmentSize(item.size), wraps = true,
                    onClick = { preview = item }, enabled = !sharing,
                    trailing = {
                        YuyuSwitch(
                            checked = item in selected, enabled = !sharing, label = item.name,
                            onCheckedChange = { keep -> selected = if (keep) selected + item else selected - item },
                        )
                    },
                )
            }
        }
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        TextButton(enabled = !sharing, onClick = onBack) { Text(YuyuStrings.t("Back")) }
        YuyuButton(
            text = YuyuStrings.t("Export & share"), onClick = { onShare(selected) },
            enabled = !sharing && selected.isNotEmpty(), loading = sharing, modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun ColumnScope.DiagnosticPreview(item: DiagnosticExport.Item) {
    if (item.image) {
        val context = LocalContext.current
        var failed by remember(item) { mutableStateOf(false) }
        val request = remember(item) {
            ImageRequest.Builder(context).data(item.file).memoryCachePolicy(CachePolicy.DISABLED)
                .diskCachePolicy(CachePolicy.DISABLED).build()
        }
        if (failed) Text(YuyuStrings.t("Couldn't read file"), color = Palette.colors.dangerStrong)
        AsyncImage(
            model = request, contentDescription = item.name, onError = { failed = true },
            modifier = Modifier.fillMaxWidth().weight(1f, fill = false).heightIn(max = 480.dp),
        )
        return
    }
    var lines by remember { mutableStateOf<List<String>?>(null) }
    var failure by remember { mutableStateOf(false) }
    val limit = 2 * 1024 * 1024
    LaunchedEffect(item) {
        try {
            lines = withContext(Dispatchers.IO) {
                val bytes = ByteArray(minOf(limit, item.size))
                item.file.inputStream().use { java.io.DataInputStream(it).readFully(bytes) }
                bytes.toString(Charsets.UTF_8).chunked(512)
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            failure = true
        }
    }
    val colors = Palette.colors
    val chunks = lines
    when {
        failure -> Text(YuyuStrings.t("Couldn't read file"), color = colors.dangerStrong)
        chunks == null -> Text(YuyuStrings.t("Preparing…"), color = colors.ink2)
        chunks.isEmpty() -> Text(YuyuStrings.t("This file is empty."), color = colors.ink2)
        else -> LazyColumn(Modifier.weight(1f, fill = false)) {
            if (item.size > limit) {
                item { Text(YuyuStrings.t("Showing the first portion of this large file."), color = colors.ink2) }
            }
            items(chunks) { text ->
                SelectionContainer { Text(text, color = colors.ink, style = YuyuType.code) }
            }
        }
    }
}
