package com.anzhiyu.yuyucode.android.ui.hosts

import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.ApkInstaller
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.settings.formatByteSize
import com.anzhiyu.yuyucode.android.ui.settings.formatPlanStorage
import com.anzhiyu.yuyucode.android.ui.common.writeExportFileSafely
import com.anzhiyu.yuyucode.android.ui.common.newFolderNameProblem
import com.anzhiyu.yuyucode.kit.client.HostDirectoryRead
import com.anzhiyu.yuyucode.kit.client.RemoteDownloadCache
import com.anzhiyu.yuyucode.kit.client.RemoteFileChangedException
import com.anzhiyu.yuyucode.kit.client.archiveFiles
import com.anzhiyu.yuyucode.kit.client.downloadFileToDir
import com.anzhiyu.yuyucode.kit.client.fsDelete
import com.anzhiyu.yuyucode.kit.client.fsMkdir
import com.anzhiyu.yuyucode.kit.client.fsRead
import com.anzhiyu.yuyucode.kit.client.readHostDirectory
import com.anzhiyu.yuyucode.kit.client.requestSyncKeyHandoff
import com.anzhiyu.yuyucode.kit.client.setSyncAutoTrustHandoff
import com.anzhiyu.yuyucode.kit.client.setSyncBackend
import com.anzhiyu.yuyucode.kit.client.setSyncDomain
import com.anzhiyu.yuyucode.kit.client.setSyncEnabled
import com.anzhiyu.yuyucode.kit.client.setSyncRequireExecutableGate
import com.anzhiyu.yuyucode.kit.client.syncNow
import com.anzhiyu.yuyucode.kit.client.syncStatus
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.FileContent
import com.anzhiyu.yuyucode.kit.model.HostAdminEvent
import com.anzhiyu.yuyucode.kit.model.HostConfigSyncState
import com.anzhiyu.yuyucode.kit.model.HostFolderPath
import com.anzhiyu.yuyucode.kit.model.HostFolderPlatform
import com.anzhiyu.yuyucode.kit.model.HostFsEntry
import java.io.File
import java.util.UUID

// ============================================================================
// 通用文件导出/分享辅助 + 主机全盘文件浏览页 + E2EE 云同步管理页
// ============================================================================

/** 通过系统分享或外部应用打开下载好的本地临时文件。 */
internal fun shareOrOpenExportedFile(
    context: Context,
    file: File,
    mimeType: String? = null,
    preferOpen: Boolean = false,
) {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    val resolvedMime = mimeType?.takeIf { it.isNotBlank() } ?: "*/*"
    if (preferOpen && resolvedMime != "application/octet-stream" && resolvedMime != "*/*") {
        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, resolvedMime)
            clipData = ClipData.newRawUri(file.name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val opened = runCatching {
            context.startActivity(
                Intent.createChooser(viewIntent, file.name)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION),
            )
        }.isSuccess
        if (opened) return
    }
    val sendIntent = Intent(Intent.ACTION_SEND).apply {
        type = resolvedMime
        putExtra(Intent.EXTRA_STREAM, uri)
        putExtra(Intent.EXTRA_TITLE, file.name)
        clipData = ClipData.newRawUri(file.name, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(
        Intent.createChooser(sendIntent, file.name)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION),
    )
}

/** 将 ZIP 字节写入应用缓存目录并唤起系统分享/保存。 */
internal suspend fun shareArchiveBytes(
    context: Context,
    filename: String,
    bytes: ByteArray,
) {
    val outFile = withContext(Dispatchers.IO) {
        val dir = File(context.serverCacheDir, "kettu-zip-${UUID.randomUUID()}")
        writeExportFileSafely(
            dir = dir,
            rawName = filename,
            extension = "zip",
            defaultStem = "archive",
            bytes = bytes,
            lastSegmentOnly = true,
        )
    }
    shareOrOpenExportedFile(context, outFile, mimeType = "application/zip", preferOpen = false)
}

internal data class NewFolderTarget(val hostId: String, val path: String) {
    fun available(currentHostId: String, directory: HostDirectoryRead, ready: Boolean): Boolean =
        ready && hostId == currentHostId && directory.listing?.path == path
}

/** What was asked for from the directory page: [open] the item or share it. */
internal data class HostFileDownload(val path: String, val open: Boolean)

/** One directory visit owns its work and the action, if any, attached to its current error. */
internal class HostFileActions(
    private val scope: CoroutineScope,
    /** Kept by the page, because a new connection starts a new visit that offers it again. */
    private val unfinished: MutableState<HostFileDownload?> = mutableStateOf(null),
    private val current: () -> Boolean,
) {
    class Issue(val text: String, val file: HostFileDownload? = null, val retry: (suspend () -> Unit)? = null)

    var busy by mutableStateOf(false)
        private set
    var issue by mutableStateOf<Issue?>(null)
        private set

    fun active() = scope.isActive && current()
    fun clear() {
        issue = null
        unfinished.value = null
    }

    fun retry(shown: Issue): Job? {
        if (shown !== issue) return null
        return perform(download = true, file = shown.file, action = shown.retry ?: return null)
    }

    /** Once the folder is here again, says that the last connection cut a download short. */
    fun offerUnfinished(fetch: suspend (HostFileDownload) -> Unit) {
        val file = unfinished.value ?: return
        issue = Issue(YuyuStrings.t("The connection dropped, so the download didn’t finish."), file) { fetch(file) }
    }

    fun perform(
        download: Boolean = false,
        fallback: String? = null,
        file: HostFileDownload? = null,
        action: suspend () -> Unit,
    ): Job? {
        if (busy || !active()) return null
        busy = true
        clear()
        unfinished.value = file
        return scope.launch {
            try {
                if (active()) action()
                if (active()) unfinished.value = null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (!active()) return@launch
                // The request can fail before the computer's state says that it is offline.
                val lost = (failure as? HostRpcException)?.code.let { it == "offline" || it == "host_restarted" }
                if (!lost) unfinished.value = null
                issue = if (download && failure is RemoteFileChangedException) {
                    Issue(YuyuStrings.t("The file changed during download. Try again."), file, action)
                } else {
                    (failure.message ?: fallback)?.let { Issue(it) }
                }
            } finally {
                busy = false
            }
        }
    }
}

@Composable
internal fun HostFileBrowserScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    startPath: String? = null,
    allowArchive: Boolean = true,
) {
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val context = LocalContext.current

    val epoch = hostUi.onlineEpoch
    var directory by remember(host, startPath) { mutableStateOf(HostDirectoryRead(startPath)) }
    var revision by remember(host, startPath) { mutableIntStateOf(0) }
    var includeHidden by remember(host, startPath) { mutableStateOf(false) }
    var loading by remember(host, startPath, epoch, revision) { mutableStateOf(epoch != null) }
    val currentDir = directory.listing.takeUnless { loading || epoch == null }
    val roots = directory.roots?.roots.orEmpty()
    val scope = key(host, startPath, epoch, revision) { rememberCoroutineScope() }
    val unfinished = remember(host, startPath) { mutableStateOf<HostFileDownload?>(null) }
    val actions = remember(scope) {
        val visit = revision
        HostFileActions(scope, unfinished) {
            revision == visit && epoch != null && host.state.value.onlineEpoch == epoch
        }
    }
    val busy = actions.busy
    val issue = actions.issue

    var viewingTextFile by remember { mutableStateOf<Pair<String, String>?>(null) }
    var newFolderTarget by remember { mutableStateOf<NewFolderTarget?>(null) }
    var newFolderName by remember { mutableStateOf("") }
    var pendingDelete by remember { mutableStateOf<HostFsEntry?>(null) }

    fun openDir(path: String?) {
        directory = HostDirectoryRead(path, directory.roots)
        actions.clear()
        revision++
    }

    val directoryError = when {
        epoch == null -> YuyuStrings.t("This computer is offline.")
        loading || currentDir != null -> null
        else -> directory.error?.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Could not open folder")
    }

    suspend fun fetch(entry: HostFsEntry, preferOpen: Boolean) {
        if (entry.isDirectory) {
            val zip = host.client.archiveFiles(paths = listOf(entry.path), filename = "${entry.name}.zip")
            if (actions.active()) shareArchiveBytes(context, zip.filename, zip.bytes)
            return
        }
        if (preferOpen) {
            val content = host.client.fsRead(entry.path)
            if (!actions.active()) return
            if (content is FileContent.Text) {
                viewingTextFile = entry.name to content.text
                return
            }
        }
        val (file, _, mime) = host.client.downloadFileToDir(
            cacheRoot = context.serverCacheDir,
            path = entry.path,
            hostId = host.id,
            expectedSize = entry.size,
            expectedMtimeMs = entry.mtimeMs,
        )
        if (!actions.active()) return
        if (ApkInstaller.isApkFile(file.name, mime)) {
            app.apkInstaller.presentDownloadedApk(file = file, displayName = entry.name, mimeType = mime)
        } else {
            shareOrOpenExportedFile(context, file, mime, preferOpen = preferOpen)
        }
    }

    fun download(entry: HostFsEntry, preferOpen: Boolean) {
        actions.perform(download = !entry.isDirectory, file = HostFileDownload(entry.path, preferOpen)) {
            fetch(entry, preferOpen)
        }
    }

    LaunchedEffect(host, startPath, epoch, revision) {
        if (epoch == null) return@LaunchedEffect
        val requested = revision
        val result = host.client.readHostDirectory(directory.path, includeHidden, directory.roots)
        directory = result.finishIfCurrent(requested, revision, sameConnection = host.state.value.onlineEpoch == epoch)
            ?: return@LaunchedEffect
        loading = false
        if (directory.listing != null) actions.offerUnfinished { file ->
            val entry = directory.listing?.entries?.firstOrNull { it.path == file.path }
                ?: throw HostRpcException("not_found", YuyuStrings.t("File not found on the host."))
            fetch(entry, file.open)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = if (YuyuStrings.isChinese()) "主机文件" else "Host files",
            subtitle = directory.path ?: hostUi.name,
            subtitlePlatform = if (directory.path == null) hostUi.platform else null,
            onBack = {
                val parent = currentDir?.parent
                if (parent != null) {
                    openDir(parent)
                } else {
                    onBack()
                }
            },
            trailing = {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.card)
                            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                            .clickable(enabled = !busy && currentDir != null) {
                                includeHidden = !includeHidden
                                openDir(directory.path)
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(
                            icon = if (includeHidden) YuyuIcon.Eye else YuyuIcon.EyeOff,
                            size = 16.dp,
                            tint = colors.ink,
                        )
                    }
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.card)
                            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                            .clickable(enabled = !busy && currentDir != null) {
                                val base = currentDir?.path ?: return@clickable
                                actions.clear()
                                newFolderName = ""
                                newFolderTarget = NewFolderTarget(host.id, base)
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.FolderAdd, size = 16.dp, tint = colors.ink)
                    }
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (directoryError != null) {
                item { HostBanner(text = directoryError, tone = "danger") }
                if (epoch != null) {
                    item {
                        TextButton(
                            onClick = {
                                // Unlike opening a folder, this keeps the unfinished download.
                                directory = HostDirectoryRead(directory.path, directory.roots)
                                revision++
                            },
                        ) { Text(YuyuStrings.t("Try again")) }
                    }
                }
            } else if (issue != null) {
                item {
                    HostBanner(
                        text = issue.text,
                        tone = "danger",
                        actionLabel = if (issue.retry != null) YuyuStrings.t("Try again") else null,
                        onAction = { actions.retry(issue) },
                    )
                }
            }

            if (roots.isNotEmpty()) {
                item {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        roots.take(4).forEach { root ->
                            key(root.stableId) {
                                val selected = currentDir?.path == root.path
                                Text(
                                    text = root.label,
                                    style = YuyuType.tag.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
                                    color = if (selected) colors.primaryInk else colors.ink2,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(if (selected) colors.primaryBg else colors.card)
                                        .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
                                        .clickable { openDir(root.path) }
                                        .padding(horizontal = 10.dp, vertical = 6.dp),
                                )
                            }
                        }
                    }
                }
            }

            if (loading) {
                item {
                    Box(modifier = Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                        DotMatrix(size = 18.dp, color = colors.ink3)
                    }
                }
            } else if (currentDir != null) {
                val entries = currentDir.entries
                if (entries.isEmpty()) {
                    item {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = if (YuyuStrings.isChinese()) "当前目录为空" else "Empty folder",
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                } else {
                    items(entries, key = { it.path }) { entry ->
                        YuyuCard(
                            modifier = Modifier.fillMaxWidth(),
                            padding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = !busy) {
                                        if (entry.isDirectory) {
                                            openDir(entry.path)
                                        } else {
                                            download(entry, preferOpen = true)
                                        }
                                    },
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                YuyuIconView(
                                    icon = when {
                                        entry.isDirectory -> YuyuIcon.Folder
                                        ApkInstaller.isApkFile(entry.name) -> YuyuIcon.Package
                                        else -> YuyuIcon.File
                                    },
                                    size = 18.dp,
                                    tint = if (entry.isDirectory) colors.folder else colors.ink3,
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = entry.name,
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (!entry.isDirectory) {
                                        Text(
                                            text = formatByteSize(entry.size),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                }
                                if (!entry.isDirectory || allowArchive) Box(
                                    modifier = Modifier
                                        .size(32.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable(enabled = !busy) {
                                            download(entry, preferOpen = false)
                                        },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    YuyuIconView(
                                        icon = if (entry.isDirectory) YuyuIcon.Archive else YuyuIcon.Download,
                                        size = 16.dp,
                                        tint = colors.ink2,
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .size(32.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable(enabled = !busy) { pendingDelete = entry },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Trash, size = 15.dp, tint = colors.danger)
                                }
                            }
                        }
                    }
                }
                if (currentDir.truncated) {
                    item {
                        val total = currentDir.total
                        Text(
                            text = if (total != null && total > entries.size) {
                                YuyuStrings.tf("Only the first %lld of %lld items are shown.", entries.size, total)
                            } else {
                                YuyuStrings.tf("Only the first %lld items are shown.", entries.size)
                            },
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            }
        }
    }

    viewingTextFile?.let { (name, text) ->
        AlertDialog(
            onDismissRequest = { viewingTextFile = null },
            title = { Text(text = name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
            text = {
                SelectionContainer {
                    Text(
                        text = text.take(12_000),
                        style = YuyuType.facts,
                        color = colors.ink,
                        modifier = Modifier.verticalScroll(rememberScrollState()),
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = { viewingTextFile = null }) {
                    Text(YuyuStrings.t("Done"))
                }
            },
        )
    }

    newFolderTarget?.let { target ->
        fun available() = target.available(
            host.id, directory, ready = !loading && epoch != null && host.state.value.onlineEpoch == epoch,
        )
        val sameHost = target.hostId == host.id
        val nameProblem = newFolderNameProblem(newFolderName, HostFolderPlatform.detect(hostUi.platform, target.path))
        val validName = HostFolderPath.isValidNewFolderName(newFolderName) && nameProblem == null
        val canRetry = sameHost && epoch != null && !loading && !busy && !available()
        val problem = when {
            sameHost && directoryError != null -> directoryError
            !sameHost || canRetry -> YuyuStrings.t("Could not open folder")
            else -> issue?.text
        }
        AlertDialog(
            onDismissRequest = { if (!busy) newFolderTarget = null },
            title = { Text(if (YuyuStrings.isChinese()) "新建文件夹" else "New folder") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = newFolderName,
                        onValueChange = { newFolderName = it },
                        isError = newFolderName.isNotEmpty() && !validName,
                        supportingText = nameProblem?.let { { Text(it) } },
                        enabled = !busy,
                        singleLine = true,
                        placeholder = { Text(if (YuyuStrings.isChinese()) "文件夹名称" else "Folder name") },
                    )
                    if (problem != null) {
                        HostBanner(
                            text = problem,
                            actionLabel = if (canRetry) YuyuStrings.t("Try again") else null,
                            onAction = { openDir(target.path) },
                        )
                    } else if (loading) {
                        Text(YuyuStrings.t("Loading…"))
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = validName && !busy && available(),
                    onClick = {
                        if (busy || !available() || !validName) return@TextButton
                        val base = target.path
                        val name = newFolderName.trim()
                        actions.perform(fallback = YuyuStrings.t("Couldn't create folder")) {
                            host.client.fsMkdir(HostFolderPath.join(base, name), base)
                            if (!actions.active()) return@perform
                            newFolderTarget = null
                            openDir(base)
                        }
                    },
                ) {
                    Text(if (YuyuStrings.isChinese()) "创建" else "Create")
                }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { newFolderTarget = null }) {
                    Text(YuyuStrings.t("Cancel"))
                }
            },
        )
    }

    pendingDelete?.let { entry ->
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text(if (YuyuStrings.isChinese()) "删除 ${entry.name}？" else "Delete ${entry.name}?") },
            text = {
                Text(
                    if (YuyuStrings.isChinese()) "可用时会移入主机回收站。" else "Moves this item to Trash on the host when available.",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val dirPath = currentDir?.path
                        pendingDelete = null
                        actions.perform {
                            host.client.fsDelete(entry.path, permanently = false)
                            withContext(Dispatchers.IO) {
                                RemoteDownloadCache(context.serverCacheDir).evictLogicalFile(
                                    hostId = host.id,
                                    remotePath = entry.path,
                                )
                            }
                            if (actions.active() && dirPath != null) openDir(dirPath)
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDelete = null }) {
                    Text(YuyuStrings.t("Cancel"))
                }
            },
        )
    }
}

@Composable
fun HostCloudSyncScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
) {
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current

    var syncState by remember(host.id) { mutableStateOf(OptimisticOverlayState<HostConfigSyncState?>(null)) }
    val sync = syncState.effective
    var loading by remember(host.id) { mutableStateOf(true) }
    var actionBusy by remember(host.id) { mutableStateOf(false) }
    val syncMutex = remember(host.id) { Mutex() }
    var error by remember(host.id) { mutableStateOf<String?>(null) }
    var showPeerPicker by remember { mutableStateOf(false) }
    var showIssues by remember { mutableStateOf(false) }

    suspend fun reload() {
        loading = sync == null
        error = null
        runCatching {
            syncState = syncState.reset(host.client.syncStatus())
        }.onFailure { error = it.message ?: YuyuStrings.t("Cloud Sync is not supported by this host.") }
        loading = false
    }

    LaunchedEffect(host.id) { reload() }

    LaunchedEffect(host.id) {
        host.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            val ev = HostAdminEvent.fromJson(obj)
            if (ev is HostAdminEvent.SyncChanged) {
                syncState = syncState.onServerSnapshot(ev.state)
            }
        }
    }

    fun mutateAction(block: suspend () -> HostConfigSyncState) {
        scope.launch {
            actionBusy = true
            error = null
            try {
                syncMutex.withLock {
                    runCatching {
                        val updated = block()
                        syncState = syncState.onServerSnapshot(updated)
                    }.onFailure { error = it.message }
                }
            } finally {
                actionBusy = false
            }
        }
    }

    fun mutateToggle(
        key: String,
        optimistic: (HostConfigSyncState) -> HostConfigSyncState,
        block: suspend () -> HostConfigSyncState,
    ) {
        val (nextState, token) = syncState.begin(key) { current -> current?.let(optimistic) }
        syncState = nextState
        error = null
        scope.launch {
            syncMutex.withLock {
                runCatching {
                    val updated = block()
                    syncState = syncState.commit(key, token, updated)
                }.onFailure { err ->
                    syncState = syncState.rollback(key, token)
                    error = err.message
                }
            }
        }
    }

    fun setDomain(domain: String, on: Boolean) {
        mutateToggle(
            key = "domain:$domain",
            optimistic = { cur ->
                // The computer says which of its two lists a domain is in, so change the one that has it.
                if (domain in cur.coreDomains) {
                    cur.copy(coreDomains = cur.coreDomains + (domain to on))
                } else {
                    cur.copy(optionalDomains = cur.optionalDomains + (domain to on))
                }
            },
        ) { host.client.setSyncDomain(domain, on) }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Cloud sync"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                if (actionBusy || sync?.status == "syncing") {
                    Box(modifier = Modifier.size(38.dp), contentAlignment = Alignment.Center) {
                        DotMatrix(size = 14.dp, color = colors.ink3)
                    }
                } else {
                    YuyuButton(
                        text = YuyuStrings.t("Sync now"),
                        compact = true,
                        enabled = !actionBusy && sync?.enabled == true && sync.keyInitialized &&
                            sync.standing != HostSyncStanding.WAITING,
                        onClick = { mutateAction { host.client.syncNow() } },
                    )
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }

            if (loading && sync == null) {
                item {
                    Box(modifier = Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                        DotMatrix(size = 18.dp, color = colors.ink3)
                    }
                }
            } else if (sync != null) {
                val st = sync!!

                // 1. Status & master toggle
                item(key = "sync_status") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        val standing = st.standing
                        if (standing != HostSyncStanding.NO_KEY) {
                            val onToggleSync: (Boolean) -> Unit = { on ->
                                mutateToggle(
                                    key = "syncEnabled",
                                    optimistic = { cur -> cur.copy(enabled = on) },
                                ) { host.client.setSyncEnabled(on) }
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .kettuSwitchRow(checked = st.enabled, onCheckedChange = onToggleSync),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = YuyuStrings.t("End-to-end encrypted cloud sync"),
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = st.standingText,
                                        style = YuyuType.facts,
                                        color = when (standing) {
                                            HostSyncStanding.FAILED -> colors.dangerStrong
                                            HostSyncStanding.WAITING -> colors.att
                                            else -> colors.ink3
                                        },
                                    )
                                }
                                YuyuSwitch(
                                    checked = st.enabled,
                                    onCheckedChange = onToggleSync,
                                    decorative = true,
                                )
                            }
                            st.standingDetail?.takeIf { it.isNotBlank() }?.let { detail ->
                                Spacer(Modifier.height(8.dp))
                                HostBanner(
                                    text = detail,
                                    icon = null,
                                    tone = when (standing) {
                                        HostSyncStanding.FAILED -> "danger"
                                        HostSyncStanding.WAITING -> "fox"
                                        else -> "neutral"
                                    },
                                )
                            }
                        } else {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = YuyuStrings.tf("Master key not initialized on %@", hostUi.name),
                                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.ink,
                                )
                                Text(
                                    text = YuyuStrings.tf(
                                        "Initialize end-to-end encrypted Cloud sync on %@ in Settings › Cloud sync, or transfer the key from an online paired computer.",
                                        hostUi.name,
                                    ),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                                if (st.activeHandoff == null && st.onlinePeers.isNotEmpty()) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Transfer key from paired computer"),
                                        icon = YuyuIcon.Key,
                                        compact = true,
                                        enabled = !actionBusy,
                                        onClick = {
                                            if (st.onlinePeers.size > 1) {
                                                showPeerPicker = true
                                            } else {
                                                mutateAction {
                                                    host.client.requestSyncKeyHandoff(st.onlinePeers.firstOrNull()?.hostId).also {
                                                        app.showToast(YuyuStrings.t("Key transfer requested"))
                                                    }
                                                }
                                            }
                                        },
                                    )
                                }
                            }
                        }
                    }
                }

                st.issuesTitle?.let { title ->
                    item(key = "sync_issues") {
                        HostBanner(
                            title = title,
                            text = st.issuesDetail,
                            icon = null,
                            tone = "warn",
                            actionLabel = YuyuStrings.t("View"),
                            onAction = { showIssues = true },
                        )
                    }
                }

                // 2. Host-local pending attention (6-digit SAS key handoff, executable gate, conflicts).
                // Remote clients only surface status here; confirming key transfers and approving
                // executable configs must be completed locally on the desktop host.
                if (st.pendingAttentionCount > 0) {
                    item(key = "sync_pending") {
                        YuyuSectionHeader(title = YuyuStrings.t("Needs review"), count = st.pendingAttentionCount)
                        Spacer(Modifier.height(4.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            st.activeHandoff?.let { handoff ->
                                HostBanner(
                                    title = handoff.requestText(hostUi.name),
                                    text = handoff.confirmText(hostUi.name, formatSasCode(handoff.sasCode)),
                                    icon = YuyuIcon.Key,
                                    tone = "warn",
                                )
                            }

                            val approvals = st.activePendingApprovals
                            if (approvals.isNotEmpty()) {
                                val instruction = YuyuStrings.tf(
                                    "Synced MCP servers, workflows, or native plugins stay paused until you review and approve them locally on %@ in Settings › Cloud sync.",
                                    hostUi.name,
                                )
                                HostBanner(
                                    title = YuyuStrings.tf("%lld executable items awaiting approval", approvals.size),
                                    text = instruction + "\n\n" + approvals.joinToString("\n") { it.shownName },
                                    icon = YuyuIcon.Shield,
                                    tone = "warn",
                                )
                            }

                            if (st.conflicts.isNotEmpty()) {
                                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        text = YuyuStrings.tf("%lld sync conflicts", st.conflicts.size),
                                        style = YuyuType.rowTitle,
                                        color = colors.warning,
                                    )
                                    st.conflicts.take(5).forEach { conflict ->
                                        Spacer(Modifier.height(6.dp))
                                        Text(
                                            text = conflict.shownName,
                                            style = YuyuType.facts,
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = conflict.shownDevices,
                                            style = YuyuType.tag,
                                            color = colors.ink3,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // 3. Encrypted Vault Storage & Key Fingerprint
                item(key = "sync_vault_storage") {
                    YuyuSectionHeader(title = YuyuStrings.t("Encrypted vault"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        val quota = st.quotaBytes?.takeIf { it > 0L }
                        if (quota != null) {
                            val fraction = (st.usedBytes.toFloat() / quota.toFloat()).coerceIn(0f, 1f)
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(text = YuyuStrings.t("Cloud storage"), style = YuyuType.rowTitle, color = colors.ink)
                                Text(text = formatPlanStorage(st.usedBytes, quota), style = YuyuType.facts, color = colors.ink2)
                            }
                            Spacer(Modifier.height(6.dp))
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(6.dp)
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(colors.ringTrack),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth(fraction.coerceAtLeast(if (st.usedBytes > 0L) 0.03f else 0f))
                                        .height(6.dp)
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(if (fraction >= 0.9f) colors.limitBad else colors.limitOk),
                                )
                            }
                            Spacer(Modifier.height(10.dp))
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuTag(text = YuyuStrings.tf("%lld objects", st.objectCount), color = colors.ink2, background = colors.subtle)
                            YuyuTag(text = YuyuStrings.tf("%lld domains", st.syncedDomainCount), color = colors.ink2, background = colors.subtle)
                            if (st.vaultGeneration > 0) {
                                YuyuTag(text = "v${st.vaultGeneration}", color = colors.ink2, background = colors.subtle)
                            }
                        }
                        st.keyFingerprint?.takeIf { it.isNotBlank() }?.let { fp ->
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(8.dp))
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        clipboard.setText(AnnotatedString(fp))
                                        app.showToast(YuyuStrings.t("Copied"))
                                    },
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(text = YuyuStrings.t("Key fingerprint"), style = YuyuType.facts, color = colors.ink3)
                                    Text(text = fp, style = YuyuType.code.copy(fontSize = 12.sp), color = colors.ink)
                                }
                                YuyuIconView(icon = YuyuIcon.Copy, size = 15.dp, tint = colors.ink3)
                            }
                        }
                    }
                }

                // 4. Storage backend selector
                if (st.availableBackends.isNotEmpty()) {
                    item(key = "sync_backends") {
                        YuyuSectionHeader(title = YuyuStrings.t("Storage backend"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            st.availableBackends.forEachIndexed { idx, opt ->
                                if (idx > 0) HostCardDivider()
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            mutateToggle(
                                                key = "syncBackend",
                                                optimistic = { cur -> cur.copy(backendId = opt.id) },
                                            ) { host.client.setSyncBackend(opt.id) }
                                        }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(text = syncName(opt.name), style = YuyuType.rowTitle, color = colors.ink)
                                        opt.description?.takeIf { it.isNotBlank() }?.let { d ->
                                            Text(text = d, style = YuyuType.facts, color = colors.ink3)
                                        }
                                    }
                                    if (st.backendId == opt.id) {
                                        YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
                                    }
                                }
                            }
                        }
                    }
                }

                // 5. Security & Trust toggles
                item(key = "sync_trust") {
                    YuyuSectionHeader(title = YuyuStrings.t("Security & trust"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        HostSwitchRow(
                            title = YuyuStrings.t("Auto-trust paired key transfer"),
                            subtitle = YuyuStrings.t("Allow already paired computers on your account to request the sync key seamlessly"),
                            checked = st.effectiveAutoTrustHandoff,
                            onCheckedChange = { on ->
                                scope.launch {
                                    if (on && !app.lock.mayChooseFullAccess()) return@launch
                                    mutateToggle(
                                        key = "autoTrustHandoff",
                                        optimistic = { cur -> cur.copy(autoTrustPairedKeyHandoff = on) },
                                    ) { host.client.setSyncAutoTrustHandoff(on) }
                                }
                            },
                        )
                        Spacer(Modifier.height(10.dp))
                        HostCardDivider(startIndent = 0.dp)
                        Spacer(Modifier.height(10.dp))
                        HostSwitchRow(
                            title = YuyuStrings.t("Require approval for executable configs"),
                            subtitle = YuyuStrings.t("Pause newly synced MCP commands, native plugins, and workflows until reviewed"),
                            checked = st.effectiveRequireExecutableGate,
                            onCheckedChange = { on ->
                                scope.launch {
                                    if (!on && !app.lock.mayChooseFullAccess()) return@launch
                                    mutateToggle(
                                        key = "requireExecutableGate",
                                        optimistic = { cur -> cur.copy(requireExecutableGate = on) },
                                    ) { host.client.setSyncRequireExecutableGate(on) }
                                }
                            },
                        )
                    }
                }

                // 6. Synced domains (core + optional, including Memory)
                if (st.keyInitialized) {
                    item(key = "sync_core_domains") {
                        SyncDomains(
                            title = YuyuStrings.t("Synced domains"),
                            domains = SYNC_CORE_DOMAINS,
                            state = st,
                            enabled = st.enabled,
                            onChange = ::setDomain,
                        )
                    }

                    item(key = "sync_optional_domains") {
                        SyncDomains(
                            title = YuyuStrings.t("Optional domains"),
                            domains = SYNC_OPTIONAL_DOMAINS,
                            state = st,
                            enabled = st.enabled,
                            onChange = ::setDomain,
                        )
                    }
                }
            }
        }
    }

    // Peer picker for requesting key handoff when multiple peers are online
    if (showPeerPicker && sync != null) {
        AlertDialog(
            onDismissRequest = { showPeerPicker = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Choose source computer"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    sync!!.onlinePeers.forEach { peer ->
                        YuyuButton(
                            text = syncName(peer.name),
                            style = YuyuButtonStyle.Subtle,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                showPeerPicker = false
                                mutateAction {
                                    host.client.requestSyncKeyHandoff(peer.hostId).also {
                                        app.showToast(YuyuStrings.t("Key transfer requested"))
                                    }
                                }
                            },
                        )
                    }
                }
            },
            confirmButton = {},
            dismissButton = {
                TextButton(onClick = { showPeerPicker = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    // What did not sync, and why
    if (showIssues) {
        AlertDialog(
            onDismissRequest = { showIssues = false },
            containerColor = colors.card,
            title = { Text(syncIssuesText("dialogTitle"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(text = syncIssuesText("dialogBody"), style = YuyuType.facts, color = colors.ink2)
                    sync?.shownIssues.orEmpty().forEach { issue ->
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(text = issue.shownName, style = YuyuType.rowTitle, color = colors.ink)
                            Text(text = issue.shownReason, style = YuyuType.facts, color = colors.ink3)
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = {
                TextButton(onClick = { showIssues = false }) { Text(YuyuStrings.t("Close"), color = colors.ink2) }
            },
        )
    }
}

/** Which kinds of content sync. One that the computer said nothing of is "Unknown", with no switch. */
@Composable
private fun SyncDomains(
    title: String,
    domains: List<String>,
    state: HostConfigSyncState,
    enabled: Boolean,
    onChange: (String, Boolean) -> Unit,
) {
    val colors = Palette.colors
    YuyuSectionHeader(title = title, count = domains.count { state.syncs(it) == true })
    Spacer(Modifier.height(4.dp))
    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
        domains.forEachIndexed { idx, domain ->
            if (idx > 0) HostCardDivider()
            val on = state.syncs(domain)
            val toggle: (Boolean) -> Unit = { onChange(domain, it) }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .then(if (on == null) Modifier else Modifier.kettuSwitchRow(on, enabled, toggle))
                    .padding(horizontal = 14.dp, vertical = 10.dp)
                    .heightIn(min = 26.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = syncDomainName(domain),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                if (on == null) {
                    Text(text = YuyuStrings.t("Unknown"), style = YuyuType.facts, color = colors.ink3)
                } else {
                    YuyuSwitch(checked = on, enabled = enabled, onCheckedChange = toggle, decorative = true)
                }
            }
        }
    }
}

private fun formatSasCode(raw: String): String {
    val digits = raw.filter { !it.isWhitespace() }
    return if (digits.length == 6) "${digits.substring(0, 3)} ${digits.substring(3)}" else raw
}
