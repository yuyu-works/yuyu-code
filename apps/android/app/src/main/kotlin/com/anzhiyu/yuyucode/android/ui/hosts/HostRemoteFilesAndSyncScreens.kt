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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.OutlinedTextField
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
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
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.settings.formatByteSize
import com.anzhiyu.yuyucode.android.ui.settings.formatPlanStorage
import com.anzhiyu.yuyucode.kit.client.RemoteDownloadCache
import com.anzhiyu.yuyucode.kit.client.approveSyncKeyHandoff
import com.anzhiyu.yuyucode.kit.client.archiveFiles
import com.anzhiyu.yuyucode.kit.client.downloadFileToDir
import com.anzhiyu.yuyucode.kit.client.fsDelete
import com.anzhiyu.yuyucode.kit.client.fsListDir
import com.anzhiyu.yuyucode.kit.client.fsMkdir
import com.anzhiyu.yuyucode.kit.client.fsRead
import com.anzhiyu.yuyucode.kit.client.fsRoots
import com.anzhiyu.yuyucode.kit.client.rejectSyncKeyHandoff
import com.anzhiyu.yuyucode.kit.client.requestSyncKeyHandoff
import com.anzhiyu.yuyucode.kit.client.resolveSyncGateItems
import com.anzhiyu.yuyucode.kit.client.setSyncAutoTrustHandoff
import com.anzhiyu.yuyucode.kit.client.setSyncBackend
import com.anzhiyu.yuyucode.kit.client.setSyncDomain
import com.anzhiyu.yuyucode.kit.client.setSyncEnabled
import com.anzhiyu.yuyucode.kit.client.setSyncRequireExecutableGate
import com.anzhiyu.yuyucode.kit.client.syncNow
import com.anzhiyu.yuyucode.kit.client.syncStatus
import com.anzhiyu.yuyucode.kit.model.FileContent
import com.anzhiyu.yuyucode.kit.model.HostAdminEvent
import com.anzhiyu.yuyucode.kit.model.HostConfigSyncState
import com.anzhiyu.yuyucode.kit.model.HostFsEntry
import com.anzhiyu.yuyucode.kit.model.HostFsListDirResult
import com.anzhiyu.yuyucode.kit.model.HostFsRoot
import com.anzhiyu.yuyucode.kit.model.HostSyncKeyHandoffRequest
import com.anzhiyu.yuyucode.kit.model.HostSyncPendingApproval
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
    val safeName = filename.replace('/', '_').replace('\\', '_').ifBlank { "archive.zip" }
    val outFile = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "kettu-zip-${UUID.randomUUID()}").apply { mkdirs() }
        File(dir, safeName).apply { writeBytes(bytes) }
    }
    shareOrOpenExportedFile(context, outFile, mimeType = "application/zip", preferOpen = false)
}

@Composable
internal fun HostFileBrowserScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
) {
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var roots by remember { mutableStateOf<List<HostFsRoot>>(emptyList()) }
    var currentDir by remember { mutableStateOf<HostFsListDirResult?>(null) }
    var includeHidden by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    var viewingTextFile by remember { mutableStateOf<Pair<String, String>?>(null) }
    var showNewFolderDialog by remember { mutableStateOf(false) }
    var newFolderName by remember { mutableStateOf("") }
    var pendingDelete by remember { mutableStateOf<HostFsEntry?>(null) }

    suspend fun openDir(path: String) {
        loading = true
        error = null
        runCatching {
            currentDir = host.client.fsListDir(path, includeHidden = includeHidden)
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not open folder") }
        loading = false
    }

    suspend fun loadRoots() {
        loading = true
        error = null
        runCatching {
            val res = host.client.fsRoots()
            roots = res.roots
            val initialPath = res.roots.firstOrNull()?.path ?: res.home.takeIf { it.isNotBlank() }
            if (initialPath != null && currentDir == null) {
                currentDir = host.client.fsListDir(initialPath, includeHidden = includeHidden)
            }
        }.onFailure { error = it.message ?: YuyuStrings.t("Host file browsing is not supported by this host.") }
        loading = false
    }

    LaunchedEffect(host.id) { loadRoots() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = if (YuyuStrings.isChinese()) "主机文件" else "Host files",
            subtitle = currentDir?.path ?: hostUi.name,
            subtitlePlatform = if (currentDir?.path == null) hostUi.platform else null,
            onBack = {
                val parent = currentDir?.parent
                if (parent != null) {
                    scope.launch { openDir(parent) }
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
                                currentDir?.path?.let { p -> scope.launch { openDir(p) } }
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
                                newFolderName = ""
                                showNewFolderDialog = true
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
            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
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
                                        .clickable { scope.launch { openDir(root.path) } }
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
                        DotMatrix(size = 18.dp, color = colors.control)
                    }
                }
            } else {
                val entries = currentDir?.entries.orEmpty()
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
                                            scope.launch { openDir(entry.path) }
                                        } else {
                                            scope.launch {
                                                busy = true
                                                error = null
                                                runCatching {
                                                    when (val content = host.client.fsRead(entry.path)) {
                                                        is FileContent.Text -> viewingTextFile = entry.name to content.text
                                                        else -> {
                                                            val (file, _, mime) = host.client.downloadFileToDir(
                                                                cacheRoot = context.cacheDir,
                                                                path = entry.path,
                                                                hostId = host.id,
                                                                expectedSize = entry.size,
                                                                expectedMtimeMs = entry.mtimeMs,
                                                            )
                                                            if (ApkInstaller.isApkFile(file.name, mime)) {
                                                                app.apkInstaller.presentDownloadedApk(
                                                                    file = file,
                                                                    displayName = entry.name,
                                                                    mimeType = mime,
                                                                )
                                                            } else {
                                                                shareOrOpenExportedFile(context, file, mime, preferOpen = true)
                                                            }
                                                        }
                                                    }
                                                }.onFailure { error = it.message }
                                                busy = false
                                            }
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
                                    tint = if (entry.isDirectory) colors.primaryInk else colors.ink3,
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
                                Box(
                                    modifier = Modifier
                                        .size(32.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable(enabled = !busy) {
                                            scope.launch {
                                                busy = true
                                                error = null
                                                runCatching {
                                                    if (entry.isDirectory) {
                                                        val zip = host.client.archiveFiles(
                                                            paths = listOf(entry.path),
                                                            filename = "${entry.name}.zip",
                                                        )
                                                        shareArchiveBytes(context, zip.filename, zip.bytes)
                                                    } else {
                                                        val (file, _, mime) = host.client.downloadFileToDir(
                                                            cacheRoot = context.cacheDir,
                                                            path = entry.path,
                                                            hostId = host.id,
                                                            expectedSize = entry.size,
                                                            expectedMtimeMs = entry.mtimeMs,
                                                        )
                                                        if (ApkInstaller.isApkFile(file.name, mime)) {
                                                            app.apkInstaller.presentDownloadedApk(
                                                                file = file,
                                                                displayName = entry.name,
                                                                mimeType = mime,
                                                            )
                                                        } else {
                                                            shareOrOpenExportedFile(context, file, mime, preferOpen = false)
                                                        }
                                                    }
                                                }.onFailure { error = it.message }
                                                busy = false
                                            }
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

    if (showNewFolderDialog) {
        AlertDialog(
            onDismissRequest = { showNewFolderDialog = false },
            title = { Text(if (YuyuStrings.isChinese()) "新建文件夹" else "New folder") },
            text = {
                OutlinedTextField(
                    value = newFolderName,
                    onValueChange = { newFolderName = it },
                    singleLine = true,
                    placeholder = { Text(if (YuyuStrings.isChinese()) "文件夹名称" else "Folder name") },
                )
            },
            confirmButton = {
                TextButton(
                    enabled = newFolderName.trim().isNotEmpty() && !busy,
                    onClick = {
                        val base = currentDir?.path ?: return@TextButton
                        val name = newFolderName.trim()
                        showNewFolderDialog = false
                        scope.launch {
                            busy = true
                            runCatching {
                                val sep = if (base.contains('\\')) '\\' else '/'
                                val nextPath = base.trimEnd('/', '\\') + sep + name
                                host.client.fsMkdir(nextPath)
                                openDir(base)
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) {
                    Text(if (YuyuStrings.isChinese()) "创建" else "Create")
                }
            },
            dismissButton = {
                TextButton(onClick = { showNewFolderDialog = false }) {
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
                        scope.launch {
                            busy = true
                            runCatching {
                                host.client.fsDelete(entry.path, trash = true)
                                withContext(Dispatchers.IO) {
                                    RemoteDownloadCache(context.cacheDir).evictLogicalFile(
                                        hostId = host.id,
                                        remotePath = entry.path,
                                    )
                                }
                                if (dirPath != null) openDir(dirPath)
                            }.onFailure { error = it.message }
                            busy = false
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

private val CORE_SYNC_DOMAIN_KEYS: List<Pair<String, () -> String>> = listOf(
    "settings" to { YuyuStrings.t("Settings & preferences") },
    "themes" to { YuyuStrings.t("Themes") },
    "skills" to { YuyuStrings.t("Skills") },
    "mcp" to { YuyuStrings.t("MCP servers") },
    "workflows" to { YuyuStrings.t("Workflows") },
    "commands-roles" to { YuyuStrings.t("Slash commands & roles") },
    "plugins" to { YuyuStrings.t("Plugins") },
    "memory" to { YuyuStrings.t("Memory (global, project & bot)") },
    "secrets" to { YuyuStrings.t("Credentials vault (E2EE)") },
    "hosts-network" to { YuyuStrings.t("Hosts & relay preferences") },
    "tasks-board" to { YuyuStrings.t("Projects & scripts metadata") },
    "client-prefs" to { YuyuStrings.t("Cross-platform UI preferences") },
)

private val OPTIONAL_SYNC_DOMAIN_KEYS: List<Pair<String, () -> String>> = listOf(
    "botPersonas" to { YuyuStrings.t("Bot personas") },
    "routines" to { YuyuStrings.t("Routines templates") },
    "sshBookmarks" to { YuyuStrings.t("SSH server bookmarks") },
    "modelProviders" to { YuyuStrings.t("Model providers") },
)

@OptIn(ExperimentalMaterial3Api::class)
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

    var sync by remember(host.id) { mutableStateOf<HostConfigSyncState?>(null) }
    var loading by remember(host.id) { mutableStateOf(true) }
    var busy by remember(host.id) { mutableStateOf(false) }
    var error by remember(host.id) { mutableStateOf<String?>(null) }
    var showApproveSheet by remember { mutableStateOf(false) }
    var showKeyHandoffSheet by remember { mutableStateOf(false) }
    var showPeerPicker by remember { mutableStateOf(false) }

    suspend fun reload() {
        loading = sync == null
        error = null
        runCatching {
            sync = host.client.syncStatus()
        }.onFailure { error = it.message ?: YuyuStrings.t("Cloud Sync is not supported by this host.") }
        loading = false
    }

    LaunchedEffect(host.id) { reload() }

    LaunchedEffect(host.id) {
        host.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            val ev = HostAdminEvent.fromJson(obj)
            if (ev is HostAdminEvent.SyncChanged) {
                sync = ev.state
            }
        }
    }

    fun mutate(block: suspend () -> HostConfigSyncState) {
        scope.launch {
            busy = true
            error = null
            runCatching { sync = block() }
                .onFailure { error = it.message }
            busy = false
        }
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
                if (busy || sync?.status == "syncing") {
                    Box(modifier = Modifier.size(38.dp), contentAlignment = Alignment.Center) {
                        DotMatrix(size = 14.dp, color = colors.control)
                    }
                } else {
                    YuyuButton(
                        text = YuyuStrings.t("Sync now"),
                        compact = true,
                        enabled = !busy && sync?.enabled == true && sync?.keyInitialized == true,
                        onClick = { mutate { host.client.syncNow() } },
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
                        DotMatrix(size = 18.dp, color = colors.control)
                    }
                }
            } else if (sync != null) {
                val st = sync!!

                // 1. Status & master toggle
                item(key = "sync_status") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        if (st.keyInitialized) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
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
                                        text = syncStatusSummary(st),
                                        style = YuyuType.facts,
                                        color = if (st.status == "error") colors.dangerStrong else colors.ink3,
                                    )
                                }
                                YuyuSwitch(
                                    checked = st.enabled,
                                    enabled = !busy,
                                    onCheckedChange = { on -> mutate { host.client.setSyncEnabled(on) } },
                                )
                            }
                            if (!st.error.isNullOrBlank()) {
                                Spacer(Modifier.height(8.dp))
                                HostBanner(text = st.error!!, tone = "danger")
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
                                if (st.onlinePeers.isNotEmpty()) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Transfer key from paired computer"),
                                        icon = YuyuIcon.Key,
                                        compact = true,
                                        enabled = !busy,
                                        onClick = {
                                            if (st.onlinePeers.size > 1) {
                                                showPeerPicker = true
                                            } else {
                                                mutate {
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

                // 2. Pending approvals (executable gate, 6-digit SAS key handoff, conflicts)
                if (st.pendingAttentionCount > 0) {
                    item(key = "sync_pending") {
                        YuyuSectionHeader(title = YuyuStrings.t("Needs review"), count = st.pendingAttentionCount)
                        Spacer(Modifier.height(4.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            st.activeHandoff?.let { handoff ->
                                HostBanner(
                                    title = YuyuStrings.t("Verify encryption key transfer"),
                                    text = YuyuStrings.tf(
                                        "%@ requested your sync key (%@). Compare code %@ before approving.",
                                        handoff.peerDeviceName,
                                        handoff.viaLabel.ifBlank { "Relay" },
                                        formatSasCode(handoff.sasCode),
                                    ),
                                    icon = YuyuIcon.Key,
                                    tone = "warn",
                                    actionLabel = YuyuStrings.t("Verify"),
                                    onAction = { showKeyHandoffSheet = true },
                                )
                            }

                            if (st.activePendingApprovals.isNotEmpty()) {
                                HostBanner(
                                    title = YuyuStrings.tf("%lld executable items awaiting approval", st.activePendingApprovals.size),
                                    text = YuyuStrings.t("Synced MCP servers, workflows, or native plugins stay paused until approved."),
                                    icon = YuyuIcon.Shield,
                                    tone = "warn",
                                    actionLabel = YuyuStrings.t("Review"),
                                    onAction = { showApproveSheet = true },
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
                                            text = "${conflict.title} · ${conflict.domain}",
                                            style = YuyuType.facts,
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = "${conflict.localDeviceName} vs ${conflict.remoteDeviceName}",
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
                                        .clickable(enabled = !busy) { mutate { host.client.setSyncBackend(opt.id) } }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(text = opt.name.ifBlank { opt.id }, style = YuyuType.rowTitle, color = colors.ink)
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
                            enabled = !busy,
                            onCheckedChange = { on -> mutate { host.client.setSyncAutoTrustHandoff(on) } },
                        )
                        Spacer(Modifier.height(10.dp))
                        HostCardDivider(startIndent = 0.dp)
                        Spacer(Modifier.height(10.dp))
                        HostSwitchRow(
                            title = YuyuStrings.t("Require approval for executable configs"),
                            subtitle = YuyuStrings.t("Pause newly synced MCP commands, native plugins, and workflows until reviewed"),
                            checked = st.effectiveRequireExecutableGate,
                            enabled = !busy,
                            onCheckedChange = { on -> mutate { host.client.setSyncRequireExecutableGate(on) } },
                        )
                    }
                }

                // 6. Synced domains (core + optional, including Memory)
                if (st.keyInitialized) {
                    item(key = "sync_core_domains") {
                        val knownCore = CORE_SYNC_DOMAIN_KEYS.map { (k, fn) -> k to fn() }
                        val extraCore = st.coreDomains.keys
                            .filter { k -> knownCore.none { it.first == k } }
                            .map { it to it }
                        val allCore = knownCore + extraCore

                        YuyuSectionHeader(title = YuyuStrings.t("Synced domains"), count = allCore.count { st.coreDomains[it.first] == true })
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            allCore.forEachIndexed { idx, (key, label) ->
                                if (idx > 0) HostCardDivider()
                                val checked = st.coreDomains[key] ?: false
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(text = label, style = YuyuType.rowTitle, color = colors.ink, modifier = Modifier.weight(1f))
                                    YuyuSwitch(
                                        checked = checked,
                                        enabled = !busy && st.enabled,
                                        onCheckedChange = { on -> mutate { host.client.setSyncDomain(key, on) } },
                                    )
                                }
                            }
                        }
                    }

                    item(key = "sync_optional_domains") {
                        val knownOpt = OPTIONAL_SYNC_DOMAIN_KEYS.map { (k, fn) -> k to fn() }
                        val extraOpt = st.optionalDomains.keys
                            .filter { k -> knownOpt.none { it.first == k } }
                            .map { it to it }
                        val allOpt = knownOpt + extraOpt

                        YuyuSectionHeader(title = YuyuStrings.t("Optional domains"), count = allOpt.count { st.optionalDomains[it.first] == true })
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            allOpt.forEachIndexed { idx, (key, label) ->
                                if (idx > 0) HostCardDivider()
                                val checked = st.optionalDomains[key] ?: false
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(text = label, style = YuyuType.rowTitle, color = colors.ink, modifier = Modifier.weight(1f))
                                    YuyuSwitch(
                                        checked = checked,
                                        enabled = !busy && st.enabled,
                                        onCheckedChange = { on -> mutate { host.client.setSyncDomain(key, on) } },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Executable config approval sheet
    if (showApproveSheet && sync != null) {
        SyncApproveExecutableSheet(
            hostName = hostUi.name,
            items = sync!!.activePendingApprovals,
            onResolve = { approveIds, rejectIds ->
                showApproveSheet = false
                mutate {
                    host.client.resolveSyncGateItems(approveIds = approveIds, rejectIds = rejectIds).also {
                        app.showToast(YuyuStrings.t("Sync items updated"))
                    }
                }
            },
            onDismiss = { showApproveSheet = false },
        )
    }

    // 6-digit SAS key transfer verification sheet
    val activeHandoff = sync?.activeHandoff
    if (showKeyHandoffSheet && activeHandoff != null) {
        SyncKeyHandoffVerifySheet(
            hostName = hostUi.name,
            handoff = activeHandoff,
            onApprove = {
                showKeyHandoffSheet = false
                mutate {
                    host.client.approveSyncKeyHandoff(activeHandoff.requestId).also {
                        app.showToast(YuyuStrings.t("Key transfer approved"))
                    }
                }
            },
            onReject = {
                showKeyHandoffSheet = false
                mutate {
                    host.client.rejectSyncKeyHandoff(activeHandoff.requestId).also {
                        app.showToast(YuyuStrings.t("Key transfer rejected"))
                    }
                }
            },
            onDismiss = { showKeyHandoffSheet = false },
        )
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
                            text = peer.name.ifBlank { peer.hostId },
                            style = YuyuButtonStyle.Subtle,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                showPeerPicker = false
                                mutate {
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
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SyncApproveExecutableSheet(
    hostName: String,
    items: List<HostSyncPendingApproval>,
    onResolve: (approveIds: List<String>, rejectIds: List<String>) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    var selectedIds by remember(items) { mutableStateOf(items.map { it.id }.toSet()) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 22.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(text = YuyuStrings.t("Approve synced executables"), style = YuyuType.navTitle, color = colors.ink)
            Text(
                text = YuyuStrings.tf("Review executable items synced to %@ before they are allowed to run.", hostName),
                style = YuyuType.facts,
                color = colors.ink3,
            )
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items.forEach { item ->
                    val checked = item.id in selectedIds
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(text = item.summary.ifBlank { item.itemId }, style = YuyuType.rowTitle, color = colors.ink)
                                Text(text = "${item.kind} · ${item.domain}", style = YuyuType.tag, color = colors.ink3)
                            }
                            YuyuSwitch(
                                checked = checked,
                                onCheckedChange = { on ->
                                    selectedIds = if (on) selectedIds + item.id else selectedIds - item.id
                                },
                            )
                        }
                        item.fullCommandLine?.let { cmd ->
                            Spacer(Modifier.height(6.dp))
                            SelectionContainer {
                                Text(
                                    text = cmd,
                                    style = YuyuType.code.copy(fontSize = 12.sp),
                                    color = colors.ink2,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(colors.codeBlock)
                                        .padding(8.dp),
                                )
                            }
                        }
                    }
                }
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                YuyuButton(
                    text = YuyuStrings.t("Reject all"),
                    style = YuyuButtonStyle.Danger,
                    modifier = Modifier.weight(1f),
                    onClick = { onResolve(emptyList(), items.map { it.id }) },
                )
                YuyuButton(
                    text = YuyuStrings.t("Approve selected"),
                    enabled = selectedIds.isNotEmpty(),
                    modifier = Modifier.weight(1f),
                    onClick = {
                        val approve = items.filter { it.id in selectedIds }.map { it.id }
                        val reject = items.filter { it.id !in selectedIds }.map { it.id }
                        onResolve(approve, reject)
                    },
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SyncKeyHandoffVerifySheet(
    hostName: String,
    handoff: HostSyncKeyHandoffRequest,
    onApprove: () -> Unit,
    onReject: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 18.dp)
                .padding(bottom = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(text = YuyuStrings.t("Verify encryption key transfer"), style = YuyuType.navTitle, color = colors.ink)
            Text(
                text = YuyuStrings.tf(
                    "Confirm that %@ and %@ both show the exact 6-digit code below before sending your Cloud Sync master key.",
                    hostName,
                    handoff.peerDeviceName,
                ),
                style = YuyuType.facts,
                color = colors.ink2,
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.card)
                    .border(0.5.dp, colors.line, RoundedCornerShape(14.dp))
                    .padding(vertical = 18.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = formatSasCode(handoff.sasCode),
                    style = YuyuType.mono.copy(fontSize = 28.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 4.sp),
                    color = colors.ink,
                )
            }
            if (handoff.viaLabel.isNotBlank()) {
                Text(
                    text = YuyuStrings.tf("Channel: %@", handoff.viaLabel),
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                YuyuButton(
                    text = YuyuStrings.t("Reject"),
                    style = YuyuButtonStyle.Danger,
                    modifier = Modifier.weight(1f),
                    onClick = onReject,
                )
                YuyuButton(
                    text = YuyuStrings.t("Approve"),
                    style = YuyuButtonStyle.Primary,
                    modifier = Modifier.weight(1f),
                    onClick = onApprove,
                )
            }
        }
    }
}

private fun formatSasCode(raw: String): String {
    val digits = raw.filter { !it.isWhitespace() }
    return if (digits.length == 6) "${digits.substring(0, 3)} ${digits.substring(3)}" else raw
}

private fun syncStatusSummary(st: HostConfigSyncState): String = when (st.status) {
    "syncing" -> YuyuStrings.t("Syncing…")
    "error" -> st.error ?: YuyuStrings.t("Sync error")
    "disabled" -> YuyuStrings.t("Off")
    else -> if (st.enabled) {
        if (st.relayPushEnabled) YuyuStrings.t("Synced · Live push active") else YuyuStrings.t("Synced")
    } else {
        YuyuStrings.t("Off")
    }
}
