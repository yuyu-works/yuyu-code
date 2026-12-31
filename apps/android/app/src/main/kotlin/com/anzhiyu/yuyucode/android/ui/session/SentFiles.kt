package com.anzhiyu.yuyucode.android.ui.session

import android.text.format.Formatter
import android.webkit.MimeTypeMap
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.writeExportFileSafely
import com.anzhiyu.yuyucode.android.ui.hosts.HostFileBrowserScreen
import com.anzhiyu.yuyucode.android.ui.hosts.shareArchiveBytes
import com.anzhiyu.yuyucode.android.ui.hosts.shareOrOpenExportedFile
import com.anzhiyu.yuyucode.kit.client.archiveFiles
import com.anzhiyu.yuyucode.kit.client.blob
import com.anzhiyu.yuyucode.kit.client.downloadFileToDir
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.SentFile
import com.anzhiyu.yuyucode.kit.model.sentFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

internal val LocalSentFiles = staticCompositionLocalOf<SentFiles?> { null }

private data class Document(val session: String, val name: String, val target: SentFile)
private class TooLarge(val size: Long) : Exception()

/** Keep the preview open even when the tapped row has scrolled out of the composition. */
internal class SentFiles(private val host: HostModel, private val roots: List<String>) {
    private var document by mutableStateOf<Document?>(null)

    fun action(source: HostModel, session: String, attachment: Attachment, open: (String) -> Unit): (() -> Unit)? {
        if (source !== host) return null
        val target = attachment.sentFile(roots) ?: return null
        if (target is SentFile.Local) return { open(target.target) }
        val name = attachment.name.substringAfterLast('/').substringAfterLast('\\').trim()
        return { document = Document(session, name.ifBlank { YuyuStrings.t("Attachment") }, target) }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    fun Preview(app: AppModel) {
        val doc = document ?: return
        key(doc) {
            ModalBottomSheet(
                onDismissRequest = { document = null },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            ) {
                DocumentPreview(app, host, doc) { document = null }
            }
        }
    }
}

@Composable
private fun DocumentPreview(app: AppModel, host: HostModel, doc: Document, close: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val colors = Palette.colors
    val folder = doc.target as? SentFile.Folder
    var browsing by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var download by remember { mutableStateOf(false) }
    var size by remember { mutableStateOf<Long?>(null) }
    var copy by remember { mutableStateOf<File?>(null) }
    var type by remember { mutableStateOf<String?>(null) }
    var text by remember { mutableStateOf<String?>(null) }
    var shared by remember { mutableStateOf(false) }
    val state by host.state.collectAsState()
    val epoch = state.onlineEpoch

    if (folder != null && browsing) {
        HostFileBrowserScreen(app, host, onBack = { browsing = false }, startPath = folder.path)
        return
    }

    fun share(file: File, open: Boolean) {
        runCatching { shareOrOpenExportedFile(context, file, type, preferOpen = open) }
            .onSuccess { shared = true }
            .onFailure { app.showToast(YuyuStrings.t("Couldn't share file")) }
    }

    DisposableEffect(Unit) {
        onDispose {
            // The receiving app may read an exported file after dismissal.
            if (!shared) copy?.let { file -> file.delete(); file.parentFile?.delete() }
        }
    }
    LaunchedEffect(epoch, attempt, download) {
        if (folder != null || copy != null || epoch == null) return@LaunchedEffect
        error = null
        size = null
        runCatchingActive {
            val (file, mime) = when (val target = doc.target) {
                is SentFile.Saved -> {
                    val blob = host.client.blob(doc.session, target.hash)
                    val ext = doc.name.substringAfterLast('.', "").ifBlank {
                        MimeTypeMap.getSingleton().getExtensionFromMimeType(blob.mimeType) ?: "bin"
                    }
                    withContext(Dispatchers.IO) {
                        writeExportFileSafely(
                            File(context.serverCacheDir, "kettu-dl-" + UUID.randomUUID()),
                            doc.name, ext, "attachment", blob.bytes,
                        )
                    } to blob.mimeType
                }
                is SentFile.Host -> {
                    val (file, _, mime) = host.client.downloadFileToDir(
                        cacheRoot = context.serverCacheDir,
                        path = target.path,
                        onProgress = { _, total -> if (!download && total > 64L * 1024 * 1024) throw TooLarge(total) },
                    )
                    file to mime
                }
                else -> return@LaunchedEffect
            }
            currentCoroutineContext().ensureActive()
            copy = file
            type = mime
            if (download) share(file, false)
            if (file.length() <= 1024 * 1024) {
                text = withContext(Dispatchers.IO) {
                    runCatching { file.readBytes().decodeToString(throwOnInvalidSequence = true) }
                        .getOrNull()?.takeUnless { '\u0000' in it }
                }
            }
        }.onFailure {
            when (it) {
                is TooLarge -> size = it.size
                else -> error = when ((it as? HostRpcException)?.code) {
                    "not_found" -> "File not found on the host."
                    "forbidden" -> "Access denied"
                    else -> "Couldn't open this file"
                }
            }
        }
    }
    Column(
        Modifier.fillMaxWidth().heightIn(max = 640.dp).padding(horizontal = 18.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row {
            Text(doc.name, Modifier.weight(1f), style = YuyuType.navTitle, color = colors.ink)
            TextButton(onClick = close) { Text(YuyuStrings.t("Close")) }
        }
        when {
            folder != null -> {
                Text(folder.path, style = YuyuType.facts, color = colors.ink2)
                Row {
                    TextButton(onClick = { browsing = true }) { Text(YuyuStrings.t("Browse folder")) }
                    TextButton(enabled = !busy, onClick = {
                        busy = true
                        scope.launch {
                            try {
                                runCatchingActive {
                                    val zip = host.client.archiveFiles(listOf(folder.path), filename = doc.name + ".zip")
                                    currentCoroutineContext().ensureActive()
                                    shareArchiveBytes(context, zip.filename, zip.bytes)
                                }.onFailure { app.showToast(YuyuStrings.t("Couldn't share file")) }
                            } finally {
                                busy = false
                            }
                        }
                    }) { Text(YuyuStrings.t("Save as ZIP…")) }
                }
            }
            copy != null -> {
                val file = copy!!
                Row {
                    TextButton(onClick = { share(file, true) }) { Text(YuyuStrings.t("Open")) }
                    TextButton(onClick = { share(file, false) }) { Text(YuyuStrings.t("Share")) }
                }
                val body = text
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    when {
                        body == null -> Text(YuyuStrings.t("Can't show this file"), color = colors.ink2)
                        body.isEmpty() -> Text(YuyuStrings.t("This file is empty."), color = colors.ink2)
                        file.extension.lowercase() in setOf("md", "markdown") -> YuyuMarkdown(markdown = body)
                        else -> SelectionContainer { Text(body, style = YuyuType.code, color = colors.ink) }
                    }
                }
            }
            epoch == null -> Text(YuyuStrings.t("This computer is offline."), color = colors.ink2)
            error != null -> {
                Text(YuyuStrings.t(error!!), color = colors.ink)
                TextButton(onClick = { attempt++ }) { Text(YuyuStrings.t("Try again")) }
            }
            size != null -> {
                Text(YuyuStrings.t("Too large to preview") + " · " + Formatter.formatFileSize(context, size!!))
                TextButton(onClick = { download = true }) { Text(YuyuStrings.t("Download & Share")) }
            }
            else -> Text(YuyuStrings.t("Loading…"), color = colors.ink2)
        }
    }
}
