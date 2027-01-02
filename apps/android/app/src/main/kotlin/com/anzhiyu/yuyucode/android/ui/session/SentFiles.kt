package com.anzhiyu.yuyucode.android.ui.session

import android.content.ClipData
import android.content.Intent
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
import androidx.core.content.FileProvider
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.writeExportFileSafely
import com.anzhiyu.yuyucode.android.ui.hosts.HostFileBrowserScreen
import com.anzhiyu.yuyucode.android.ui.hosts.shareOrOpenExportedFile
import com.anzhiyu.yuyucode.kit.client.RemoteFileChangedException
import com.anzhiyu.yuyucode.kit.client.blob
import com.anzhiyu.yuyucode.kit.client.downloadFileToDir
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.SentFile
import com.anzhiyu.yuyucode.kit.model.sentFile
import com.anzhiyu.yuyucode.kit.model.sentFileMimeType
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

internal val LocalSentFiles = staticCompositionLocalOf<SentFiles?> { null }

private data class Document(val session: String, val name: String, val target: SentFile, val mimeType: String?)
private class TooLarge(val size: Long) : Exception()

/** Keep the preview open even when the tapped row has scrolled out of the composition. */
internal class SentFiles(private val host: HostModel, private val roots: List<String>) {
    private var document by mutableStateOf<Document?>(null)

    fun action(source: HostModel, session: String, attachment: Attachment, open: (String) -> Unit): (() -> Unit)? {
        if (source !== host) return null
        val target = attachment.sentFile(roots) ?: return null
        if (target is SentFile.Local) return { open(target.target) }
        val name = attachment.name.substringAfterLast('/').substringAfterLast('\\').trim()
        return { document = Document(session, name.ifBlank { YuyuStrings.t("Attachment") }, target, attachment.mimeType) }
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
    val colors = Palette.colors
    val folder = doc.target as? SentFile.Folder
    var browsing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var download by remember { mutableStateOf(false) }
    var size by remember { mutableStateOf<Long?>(null) }
    var copy by remember { mutableStateOf<File?>(null) }
    var type by remember { mutableStateOf<String?>(null) }
    var text by remember { mutableStateOf<String?>(null) }
    var shared by remember { mutableStateOf(false) }
    val epoch by host.state.collectSliceAsState(host.id) { it.onlineEpoch }

    if (folder != null && browsing) {
        HostFileBrowserScreen(
            app, host, onBack = { browsing = false }, startPath = folder.path, allowArchive = false,
        )
        return
    }

    fun share(file: File) {
        runCatching { shareOrOpenExportedFile(context, file, type, preferOpen = false) }
            .onSuccess { shared = true }
            .onFailure { app.showToast(YuyuStrings.t("Couldn't share file")) }
    }

    fun open(file: File, mime: String) {
        runCatching {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            context.startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mime)
                clipData = ClipData.newRawUri(file.name, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            })
        }.onSuccess { shared = true }
            .onFailure { app.showToast(YuyuStrings.t("Couldn't open this file")) }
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
            val mimeTypes = MimeTypeMap.getSingleton()
            fun resolveType(name: String) = sentFileMimeType(doc.mimeType, name) {
                mimeTypes.getMimeTypeFromExtension(it)
            }
            val (file, mime) = when (val target = doc.target) {
                is SentFile.Saved -> {
                    val blob = host.client.blob(doc.session, target.hash)
                    val mime = resolveType(doc.name)
                    val ext = doc.name.substringAfterLast('.', "").ifBlank {
                        mime?.let { mimeTypes.getExtensionFromMimeType(it) } ?: "bin"
                    }
                    withContext(Dispatchers.IO) {
                        writeExportFileSafely(
                            File(context.serverCacheDir, "kettu-dl-" + UUID.randomUUID()),
                            doc.name, ext, "attachment", blob.bytes,
                        )
                    } to mime
                }
                is SentFile.Host -> {
                    val (file, name) = host.client.downloadFileToDir(
                        cacheRoot = context.serverCacheDir,
                        path = target.path,
                        onProgress = { _, total -> if (!download && total > 64L * 1024 * 1024) throw TooLarge(total) },
                    )
                    file to resolveType(name)
                }
                else -> return@LaunchedEffect
            }
            currentCoroutineContext().ensureActive()
            copy = file
            type = mime
            if (download) share(file)
            if (file.length() <= 1024 * 1024) {
                text = withContext(Dispatchers.IO) {
                    runCatching { file.readBytes().decodeToString(throwOnInvalidSequence = true) }
                        .getOrNull()?.takeUnless { '\u0000' in it }
                }
            }
        }.onFailure {
            when (it) {
                is TooLarge -> size = it.size
                is RemoteFileChangedException -> error = "The file changed during download. Try again."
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
                TextButton(onClick = { browsing = true }) { Text(YuyuStrings.t("Browse folder")) }
            }
            copy != null -> {
                val file = copy!!
                Row {
                    type?.let { mime ->
                        TextButton(onClick = { open(file, mime) }) { Text(YuyuStrings.t("Open")) }
                    }
                    TextButton(onClick = { share(file) }) { Text(YuyuStrings.t("Share")) }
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
