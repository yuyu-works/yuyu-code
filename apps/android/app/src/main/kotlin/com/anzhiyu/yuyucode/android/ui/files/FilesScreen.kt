package com.anzhiyu.yuyucode.android.ui.files

import android.graphics.BitmapFactory
import android.net.Uri
import android.widget.MediaController
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.failureWords
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.system.ApkInstallFailureReason
import com.anzhiyu.yuyucode.android.system.ApkInstaller
import com.anzhiyu.yuyucode.android.system.FocusManagedVideoView
import com.anzhiyu.yuyucode.android.system.ApkValidationResult
import com.anzhiyu.yuyucode.android.theme.YuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.AllowLandscapeEffect
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.FileViewerTarget
import com.anzhiyu.yuyucode.android.ui.common.ImageViewerDialog
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.LinkTapDecision
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.ViewerImage
import com.anzhiyu.yuyucode.android.ui.common.createRemoteMediaViewerImage
import com.anzhiyu.yuyucode.android.ui.common.findCaseInsensitiveMatchSpans
import com.anzhiyu.yuyucode.android.ui.common.formatApkSize
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.resolveFileViewerTarget
import com.anzhiyu.yuyucode.android.ui.common.routeLinkTap
import com.anzhiyu.yuyucode.android.ui.common.shareImage
import com.anzhiyu.yuyucode.android.ui.hosts.shareArchiveBytes
import com.anzhiyu.yuyucode.android.ui.hosts.shareOrOpenExportedFile
import com.anzhiyu.yuyucode.android.ui.main.RegisterTabletWorkbenchHeader
import com.anzhiyu.yuyucode.android.ui.main.SecondaryTopBar
import com.anzhiyu.yuyucode.android.ui.main.TabletWorkbenchHeaderAction
import com.anzhiyu.yuyucode.android.ui.workflow.rememberOnline
import com.anzhiyu.yuyucode.kit.client.archiveFiles
import com.anzhiyu.yuyucode.kit.client.createFile
import com.anzhiyu.yuyucode.kit.client.deleteFiles
import com.anzhiyu.yuyucode.kit.client.RemoteFileChangedException
import com.anzhiyu.yuyucode.kit.client.downloadFileToDir
import com.anzhiyu.yuyucode.kit.client.fileDiff
import com.anzhiyu.yuyucode.kit.client.files
import com.anzhiyu.yuyucode.kit.client.gitChanges
import com.anzhiyu.yuyucode.kit.client.gitStatus
import com.anzhiyu.yuyucode.kit.client.isTrashUnavailable
import com.anzhiyu.yuyucode.kit.client.readFile
import com.anzhiyu.yuyucode.kit.client.readMedia
import com.anzhiyu.yuyucode.kit.client.renameFile
import com.anzhiyu.yuyucode.kit.client.searchFiles
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.highlight.CodeHighlighter
import com.anzhiyu.yuyucode.kit.highlight.CodeLanguage
import com.anzhiyu.yuyucode.kit.highlight.HighlightSpan
import com.anzhiyu.yuyucode.kit.highlight.HighlightTokenType
import com.anzhiyu.yuyucode.kit.model.ChangeStatus
import com.anzhiyu.yuyucode.kit.model.CodeChanges
import com.anzhiyu.yuyucode.kit.model.DiffLine
import com.anzhiyu.yuyucode.kit.model.FileContent
import com.anzhiyu.yuyucode.kit.model.FileList
import com.anzhiyu.yuyucode.kit.model.FileMatch
import com.anzhiyu.yuyucode.kit.model.FilePath
import com.anzhiyu.yuyucode.kit.model.FileTree
import com.anzhiyu.yuyucode.kit.model.MediaKind
import com.anzhiyu.yuyucode.kit.model.MediaRead
import com.anzhiyu.yuyucode.kit.model.PathFilter
import com.anzhiyu.yuyucode.kit.model.TextLines
import java.io.File
import java.util.Locale

// ============================================================================
// Project File Browser (with CRUD) & Syntax-Highlighted File Viewer / Editor
// (1:1 parity with hi-fi `g6-workbench` & iOS PR #222 FilesPage / FilePreview)
// ============================================================================

private fun downloadError(error: Throwable, computer: String): String = when (error) {
    is RemoteFileChangedException -> YuyuStrings.t("The file changed during download. Try again.")
    is HostRpcException -> failureWords(error, computer)
    else -> error.message ?: YuyuStrings.t("Download failed")
}

/** Whether the same download may go through later: the file changed meanwhile, or the computer was lost. */
private fun canDownloadAgain(error: Throwable): Boolean = error is RemoteFileChangedException ||
    (error is HostRpcException && error.code in setOf("offline", "host_offline", "host_restarted", "timeout"))

/** Says why [download] from [computer] failed, and offers it again where that helps while [current] holds. */
internal suspend fun runFileDownload(
    computer: String,
    toast: (message: String, retry: (() -> Unit)?) -> Unit,
    current: () -> Boolean,
    retry: () -> Unit,
    download: suspend () -> Unit,
) {
    runCatching { download() }.onFailure { error ->
        val again: () -> Unit = { if (current()) retry() }
        toast(downloadError(error, computer), again.takeIf { canDownloadAgain(error) })
    }
}

private fun AppModel.downloadToast(message: String, retry: (() -> Unit)?) =
    showToast(message, actionLabel = retry?.let { YuyuStrings.t("Retry") }, onAction = retry)

private enum class FilesScopeTab { Changes, All }

private data class NewItemRequest(
    val folderPath: String,
    val isFolder: Boolean,
)

private data class PendingFileTarget(
    val path: String,
    val isFolder: Boolean,
)

/**
 * Project file tree panel with file/folder CRUD (`files.create`, `files.rename`, `files.delete`),
 * `Changes (N) | All files` scope toggle, `?` full-text search grouped by file, hidden-files toggle,
 * ZIP download, and optional session mention support (works directly from a Project without a session).
 */
@OptIn(ExperimentalFoundationApi::class, ExperimentalMaterial3Api::class)
@Composable
fun FilesPanelScreen(
    app: AppModel,
    host: HostModel,
    projectPath: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    sessionRef: SessionRef? = null,
    onMentionPath: ((String) -> Unit)? = null,
    embedded: Boolean = false,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val isOnline = rememberOnline(host)

    var fileList by remember(host.id, projectPath) { mutableStateOf<FileList?>(null) }
    var gitStatusByPath by remember(host.id, projectPath) { mutableStateOf<Map<String, ChangeStatus>>(emptyMap()) }
    var dirtyFolders by remember(host.id, projectPath) { mutableStateOf<Set<String>>(emptySet()) }
    var openFolders by remember(host.id, projectPath) { mutableStateOf<Set<String>>(emptySet()) }
    var showHidden by remember(host.id, projectPath) { mutableStateOf(false) }
    var scopeTab by remember(host.id, projectPath) { mutableStateOf(FilesScopeTab.All) }
    var loading by remember(host.id, projectPath) { mutableStateOf(true) }
    var loadError by remember(host.id, projectPath) { mutableStateOf<String?>(null) }
    var archivingZip by remember { mutableStateOf(false) }
    var moreMenuOpen by remember { mutableStateOf(false) }

    var query by remember { mutableStateOf("") }
    var contentMatches by remember { mutableStateOf<List<FileMatch>>(emptyList()) }
    var contentTruncated by remember { mutableStateOf(false) }
    var searchingContent by remember { mutableStateOf(false) }
    var searchError by remember { mutableStateOf<String?>(null) }
    var searchAttempt by remember { mutableIntStateOf(0) }

    // CRUD modals & dialogs
    var newItemRequest by remember { mutableStateOf<NewItemRequest?>(null) }
    var renameTarget by remember { mutableStateOf<PendingFileTarget?>(null) }
    var renameDraft by remember { mutableStateOf("") }
    var deleteTarget by remember { mutableStateOf<PendingFileTarget?>(null) }
    var permanentDeleteTarget by remember { mutableStateOf<PendingFileTarget?>(null) }
    var crudBusy by remember { mutableStateOf(false) }
    var editingNewFile by rememberSaveable(host.id, projectPath) { mutableStateOf<String?>(null) }
    var newFileDraftId by rememberSaveable(host.id, projectPath) { mutableStateOf<String?>(null) }

    suspend fun loadFiles() {
        loading = fileList == null
        loadError = null
        runCatchingActive {
            val list = host.client.files(projectPath)
            fileList = list
            val status = runCatching { host.client.gitStatus(projectPath) }.getOrNull()
            val changes = runCatching { host.client.gitChanges(projectPath) }.getOrDefault(emptyList())
            val mapped = LinkedHashMap<String, ChangeStatus>()
            val folders = HashSet<String>()
            for (ch in changes) {
                val rel = status?.projectRelative(ch.path) ?: ch.path
                mapped[rel] = ch.status
                folders.addAll(FilePath.foldersAbove(rel))
            }
            gitStatusByPath = mapped
            dirtyFolders = folders
        }.onFailure { err ->
            val message = err.message ?: YuyuStrings.t("Couldn't list the files")
            if (fileList == null) loadError = message else app.showToast(message)
        }
        loading = false
    }

    LaunchedEffect(host.id, projectPath) {
        loadFiles()
    }

    // Open newly created file directly in the monospace editor
    val openNewFile = editingNewFile
    if (openNewFile != null) {
        val activeNewDraftId = newFileDraftId ?: FileEditorDraftStore.newDraftId().also { newFileDraftId = it }
        FileEditorScreen(
            app = app,
            host = host,
            projectPath = projectPath,
            filePath = openNewFile,
            initialText = "",
            initialVersion = EMPTY_FILE_VERSION,
            draftId = activeNewDraftId,
            onSaved = { _, _, closeEditor ->
                scope.launch { loadFiles() }
                if (closeEditor) {
                    editingNewFile = null
                    newFileDraftId = null
                    onNavigate(AppRoute.FileViewer(host.id, projectPath, openNewFile, null))
                }
            },
            onDismiss = {
                editingNewFile = null
                newFileDraftId = null
                scope.launch { loadFiles() }
            },
        )
        return
    }

    val isContentSearch = query.startsWith("?")
    val contentQuery = remember(query) { query.removePrefix("?").trim() }
    val isFiltering = query.isNotBlank()

    LaunchedEffect(isContentSearch, contentQuery, host.id, projectPath, searchAttempt) {
        if (!isContentSearch || contentQuery.length < 2) {
            contentMatches = emptyList()
            contentTruncated = false
            searchingContent = false
            searchError = null
            return@LaunchedEffect
        }
        searchingContent = true
        searchError = null
        delay(240)
        runCatchingActive {
            val res = host.client.searchFiles(projectPath, contentQuery)
            contentMatches = res.matches
            contentTruncated = res.truncated
        }.onFailure { err ->
            searchError = err.message ?: YuyuStrings.t("Search failed")
        }
        searchingContent = false
    }

    val allPaths = remember(fileList?.paths, showHidden) {
        val raw = fileList?.paths.orEmpty()
        if (showHidden) raw else raw.filterNot(::isHiddenPath)
    }
    val changedPaths = remember(gitStatusByPath, allPaths) {
        val changedSet = gitStatusByPath.keys
        changedSet.sortedBy { it.lowercase(Locale.ROOT) }
    }
    val tree = remember(allPaths) { FileTree(allPaths) }
    val visibleRows = remember(tree, openFolders) { tree.rows(openFolders) }
    val pathMatches = remember(allPaths, query, isContentSearch) {
        if (isContentSearch || query.isBlank()) null else PathFilter.filter(query, allPaths, limit = 150)
    }
    val groupedContentMatches = remember(contentMatches) {
        contentMatches.groupBy { it.path }.entries.toList()
    }
    val projectName = remember(projectPath) {
        host.state.value.projectName(projectPath).ifBlank { projectPath.substringAfterLast('/').ifBlank { projectPath } }
    }

    fun copyAbsolutePath(relativePath: String) {
        val full = FilePath.joinHostPath(projectPath, relativePath)
        clipboard.setText(AnnotatedString(full))
        app.showToast(YuyuStrings.t("Path copied"))
    }

    fun mentionInConversation(relativePath: String) {
        if (onMentionPath != null) {
            onMentionPath(relativePath)
            onBack()
            return
        }
        val ref = sessionRef ?: return
        val session = host.sessionModel(ref.sessionId)
        val cur = session.state.value.draft
        val token = "@$relativePath "
        val next = if (cur.isEmpty() || cur.last().isWhitespace()) cur + token else "$cur $token"
        session.updateDraft(next)
        app.showToast(YuyuStrings.t("Added to message"))
        onBack()
    }

    val page = host to projectPath
    val currentPage = rememberUpdatedState(page)
    fun onThisPage() = scope.isActive && currentPage.value == page

    fun shareItem(target: PendingFileTarget) {
        scope.launch {
            archivingZip = true
            runFileDownload(host.state.value.name, app::downloadToast, ::onThisPage, { shareItem(target) }) {
                if (target.isFolder) {
                    val zipName = "${FilePath.name(target.path)}.zip"
                    val zip = host.client.archiveFiles(
                        paths = listOf(target.path),
                        projectPath = projectPath,
                        filename = zipName,
                    )
                    shareArchiveBytes(context, zip.filename, zip.bytes)
                } else {
                    val (file, _, mime) = host.client.downloadFileToDir(
                        cacheRoot = context.serverCacheDir,
                        path = target.path,
                        projectPath = projectPath,
                        hostId = host.id,
                    )
                    shareOrOpenExportedFile(context, file, mime, preferOpen = false)
                }
            }
            archivingZip = false
        }
    }

    fun shareProject() {
        if (archivingZip) return
        scope.launch {
            archivingZip = true
            runFileDownload(host.state.value.name, app::downloadToast, ::onThisPage, { shareProject() }) {
                val zip = host.client.archiveFiles(
                    paths = listOf("."),
                    projectPath = projectPath,
                    filename = "$projectName.zip",
                )
                shareArchiveBytes(context, zip.filename, zip.bytes)
            }
            archivingZip = false
        }
    }

    fun installApkItem(target: PendingFileTarget) {
        if (target.isFolder || archivingZip) return
        scope.launch {
            archivingZip = true
            runFileDownload(host.state.value.name, app::downloadToast, ::onThisPage, { installApkItem(target) }) {
                val (file, name, mime) = host.client.downloadFileToDir(
                    cacheRoot = context.serverCacheDir,
                    path = target.path,
                    projectPath = projectPath,
                    hostId = host.id,
                )
                app.apkInstaller.requestInstall(file = file, displayName = name, mimeType = mime)
            }
            archivingZip = false
        }
    }

    val moreDropdownMenu: @Composable () -> Unit = {
        DropdownMenu(
            expanded = moreMenuOpen,
            onDismissRequest = { moreMenuOpen = false },
            modifier = Modifier.background(colors.card),
        ) {
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("New file"), style = YuyuType.body, color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.FileAdd, size = 17.dp, tint = colors.iconInk) },
                onClick = {
                    moreMenuOpen = false
                    newItemRequest = NewItemRequest(folderPath = "", isFolder = false)
                },
            )
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("New folder"), style = YuyuType.body, color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.FolderAdd, size = 17.dp, tint = colors.iconInk) },
                onClick = {
                    moreMenuOpen = false
                    newItemRequest = NewItemRequest(folderPath = "", isFolder = true)
                },
            )
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Show hidden files"), style = YuyuType.body, color = colors.ink) },
                leadingIcon = {
                    YuyuIconView(
                        icon = if (showHidden) YuyuIcon.Check else YuyuIcon.Eye,
                        size = 17.dp,
                        tint = if (showHidden) colors.control else colors.iconInk,
                    )
                },
                onClick = {
                    moreMenuOpen = false
                    showHidden = !showHidden
                },
            )
            if (openFolders.isNotEmpty()) {
                DropdownMenuItem(
                    text = { Text(YuyuStrings.t("Collapse all"), style = YuyuType.body, color = colors.ink) },
                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Shrink, size = 17.dp, tint = colors.iconInk) },
                    onClick = {
                        moreMenuOpen = false
                        openFolders = emptySet()
                    },
                )
            }
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Download as ZIP…"), style = YuyuType.body, color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Archive, size = 17.dp, tint = colors.iconInk) },
                enabled = !archivingZip,
                onClick = {
                    moreMenuOpen = false
                    shareProject()
                },
            )
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Refresh"), style = YuyuType.body, color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Refresh, size = 17.dp, tint = colors.iconInk) },
                onClick = {
                    moreMenuOpen = false
                    scope.launch { loadFiles() }
                },
            )
        }
    }

    RegisterTabletWorkbenchHeader(
        enabled = embedded,
        subtitle = projectName,
        actions = listOf(
            TabletWorkbenchHeaderAction(
                id = "files_more",
                icon = YuyuIcon.More,
                contentDescription = YuyuStrings.t("More"),
                onClick = { moreMenuOpen = true },
                menuContent = moreDropdownMenu,
            ),
        ),
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .navigationBarsPadding(),
    ) {
        if (!embedded) {
            SecondaryTopBar(
                title = YuyuStrings.t("Files"),
                subtitle = projectName,
                onBack = onBack,
                trailing = {
                    Box {
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .clip(CircleShape)
                                .background(colors.card)
                                .border(0.5.dp, colors.line, CircleShape)
                                .clickable { moreMenuOpen = true },
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.More, size = 18.dp, tint = colors.ink)
                        }
                        moreDropdownMenu()
                    }
                },
            )
        }

        // Search bar + Changes (N) / All files segmented control (collapses while filtering)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.app)
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.subtle)
                    .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(
                    icon = if (isContentSearch) YuyuIcon.FolderSearch else YuyuIcon.Search,
                    size = 16.dp,
                    tint = colors.ink3,
                )
                Box(modifier = Modifier.weight(1f)) {
                    if (query.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("Filter, or ? to search in files"),
                            style = YuyuType.body,
                            color = colors.faint,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = YuyuType.body.copy(color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (query.isNotEmpty()) {
                    YuyuIconView(
                        icon = YuyuIcon.XCircle,
                        size = 16.dp,
                        tint = colors.ink3,
                        modifier = Modifier.clickable { query = "" },
                    )
                }
            }

            if (!isFiltering && changedPaths.isNotEmpty()) {
                YuyuSegmentedControl(
                    options = listOf(
                        FilesScopeTab.Changes to "${YuyuStrings.t("Changes")} (${changedPaths.size})",
                        FilesScopeTab.All to YuyuStrings.t("All files"),
                    ),
                    selected = scopeTab,
                    onSelect = { scopeTab = it },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }

        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

        when {
            loading -> {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    DotMatrix(size = 20.dp, color = colors.ink3, animated = true)
                }
            }
            loadError != null -> {
                Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        YuyuIconView(icon = YuyuIcon.Alert, size = 32.dp, tint = colors.faint)
                        Text(text = loadError.orEmpty(), style = YuyuType.body, color = colors.ink3)
                        YuyuButton(
                            text = YuyuStrings.t("Try again"),
                            compact = true,
                            enabled = !loading && isOnline,
                            onClick = { scope.launch { loadFiles() } },
                        )
                    }
                }
            }
            isContentSearch -> {
                when {
                    contentQuery.length < 2 -> {
                        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                            Text(
                                text = YuyuStrings.t("Type at least 2 characters after ? to search inside files"),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                    searchingContent -> {
                        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            DotMatrix(size = 20.dp, color = colors.ink3, animated = true)
                        }
                    }
                    searchError != null -> {
                        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Text(text = searchError.orEmpty(), style = YuyuType.body, color = colors.dangerStrong)
                                YuyuButton(
                                    text = YuyuStrings.t("Try again"),
                                    compact = true,
                                    enabled = !searchingContent && isOnline,
                                    onClick = { searchAttempt++ },
                                )
                            }
                        }
                    }
                    contentMatches.isEmpty() -> {
                        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                            Text(text = YuyuStrings.t("No matches found"), style = YuyuType.body, color = colors.ink3)
                        }
                    }
                    else -> {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(bottom = 24.dp),
                        ) {
                            item(key = "match_banner") {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(colors.subtle)
                                        .padding(horizontal = 16.dp, vertical = 7.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = if (contentTruncated) {
                                            YuyuStrings.tf("%lld+ matches in %lld files", contentMatches.size, groupedContentMatches.size)
                                        } else {
                                            YuyuStrings.tf("%lld matches in %lld files", contentMatches.size, groupedContentMatches.size)
                                        },
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                    )
                                }
                            }
                            groupedContentMatches.forEach { (matchPath, fileMatches) ->
                                item(key = "hdr:$matchPath") {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .background(colors.desk)
                                            .clickable {
                                                onNavigate(AppRoute.FileViewer(host.id, projectPath, matchPath, fileMatches.first().line))
                                            }
                                            .padding(horizontal = 16.dp, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        YuyuIconView(icon = fileIconForPath(matchPath), size = 16.dp, tint = colors.iconInk)
                                        Text(
                                            text = FilePath.name(matchPath),
                                            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        val folder = FilePath.folder(matchPath)
                                        if (folder.isNotEmpty()) {
                                            Text(
                                                text = folder,
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                        } else {
                                            Spacer(Modifier.weight(1f))
                                        }
                                        YuyuTag(text = fileMatches.size.toString(), color = colors.ink2, background = colors.subtle)
                                    }
                                }
                                itemsIndexed(fileMatches, key = { idx, m -> "match:${m.path}:${m.line}:$idx" }) { _, match ->
                                    ContentMatchLineRow(
                                        match = match,
                                        query = contentQuery,
                                        onClick = {
                                            onNavigate(AppRoute.FileViewer(host.id, projectPath, match.path, match.line))
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }
            pathMatches != null -> {
                val hits = pathMatches.matches
                if (hits.isEmpty()) {
                    Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(text = YuyuStrings.t("No matching files"), style = YuyuType.body, color = colors.ink3)
                    }
                } else {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(vertical = 4.dp),
                    ) {
                        items(LazyListKeyUtils.deduplicateByKey(hits) { it.path }, key = { "hit:${it.path}" }) { hit ->
                            var menuOpen by remember(hit.path) { mutableStateOf(false) }
                            val target = PendingFileTarget(hit.path, isFolder = false)
                            Box {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .combinedClickable(
                                            onClick = { onNavigate(AppRoute.FileViewer(host.id, projectPath, hit.path, null)) },
                                            onLongClick = {
                                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                                menuOpen = true
                                            },
                                        )
                                        .padding(horizontal = 16.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    YuyuIconView(icon = fileIconForPath(hit.path), size = 18.dp, tint = colors.iconInk)
                                    Text(
                                        text = highlightPositions(hit.path, hit.positions, colors),
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    gitStatusByPath[hit.path]?.let { GitStatusBadge(status = it) }
                                }
                                FileContextDropdown(
                                    expanded = menuOpen,
                                    target = target,
                                    canMention = sessionRef != null || onMentionPath != null,
                                    onDismiss = { menuOpen = false },
                                    onNewFile = { newItemRequest = NewItemRequest(FilePath.folder(hit.path), false) },
                                    onNewFolder = { newItemRequest = NewItemRequest(FilePath.folder(hit.path), true) },
                                    onCopyPath = { copyAbsolutePath(hit.path) },
                                    onCopyRelative = {
                                        clipboard.setText(AnnotatedString(hit.path))
                                        app.showToast(YuyuStrings.t("Path copied"))
                                    },
                                    onMention = { mentionInConversation(hit.path) },
                                    onShare = { shareItem(target) },
                                    onRename = {
                                        renameTarget = target
                                        renameDraft = FilePath.name(target.path)
                                    },
                                    onDelete = { deleteTarget = target },
                                )
                            }
                            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 44.dp))
                        }
                    }
                }
            }
            scopeTab == FilesScopeTab.Changes && changedPaths.isNotEmpty() -> {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(vertical = 4.dp),
                ) {
                    items(LazyListKeyUtils.deduplicateByKey(changedPaths) { it }, key = { "chg:$it" }) { relPath ->
                        val status = gitStatusByPath[relPath]
                        var menuOpen by remember(relPath) { mutableStateOf(false) }
                        val target = PendingFileTarget(relPath, isFolder = false)
                        Box {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .combinedClickable(
                                        onClick = { onNavigate(AppRoute.FileViewer(host.id, projectPath, relPath, null)) },
                                        onLongClick = {
                                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                            menuOpen = true
                                        },
                                    )
                                    .padding(horizontal = 16.dp, vertical = 11.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                YuyuIconView(
                                    icon = fileIconForPath(relPath),
                                    size = 18.dp,
                                    tint = status?.let { gitStatusColor(it, colors) } ?: colors.iconInk,
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = FilePath.name(relPath),
                                        style = YuyuType.rowTitle,
                                        color = if (status == ChangeStatus.DELETED) colors.ink3 else colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    val dir = FilePath.folder(relPath)
                                    if (dir.isNotEmpty()) {
                                        Text(
                                            text = dir,
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                                status?.let { GitStatusBadge(status = it) }
                            }
                            FileContextDropdown(
                                expanded = menuOpen,
                                target = target,
                                canMention = sessionRef != null || onMentionPath != null,
                                onDismiss = { menuOpen = false },
                                onNewFile = { newItemRequest = NewItemRequest(FilePath.folder(relPath), false) },
                                onNewFolder = { newItemRequest = NewItemRequest(FilePath.folder(relPath), true) },
                                onCopyPath = { copyAbsolutePath(relPath) },
                                onCopyRelative = {
                                    clipboard.setText(AnnotatedString(relPath))
                                    app.showToast(YuyuStrings.t("Path copied"))
                                },
                                onMention = { mentionInConversation(relPath) },
                                onInstallApk = if (ApkInstaller.isApkFile(target.path)) {
                                    { installApkItem(target) }
                                } else {
                                    null
                                },
                                onShare = { shareItem(target) },
                                onRename = {
                                    renameTarget = target
                                    renameDraft = FilePath.name(target.path)
                                },
                                onDelete = { deleteTarget = target },
                            )
                        }
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 44.dp))
                    }
                }
            }
            visibleRows.isEmpty() -> {
                Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        YuyuIconView(icon = YuyuIcon.Folder, size = 32.dp, tint = colors.faint)
                        Text(text = YuyuStrings.t("No files in this project"), style = YuyuType.body, color = colors.ink3)
                        YuyuButton(
                            text = YuyuStrings.t("New file"),
                            icon = YuyuIcon.FileAdd,
                            compact = true,
                            onClick = { newItemRequest = NewItemRequest("", false) },
                        )
                    }
                }
            }
            else -> {
                val visibleRowKeys = remember(visibleRows) {
                    LazyListKeyUtils.uniqueScopedKeys("tree", visibleRows) {
                        "${if (it.isFolder) "d" else "f"}:${it.id}"
                    }
                }
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(vertical = 4.dp),
                ) {
                    itemsIndexed(visibleRows, key = { idx, _ -> visibleRowKeys[idx] }) { _, row ->
                        val isOpen = row.isFolder && row.path in openFolders
                        var menuOpen by remember(row.id) { mutableStateOf(false) }
                        val target = PendingFileTarget(row.path, row.isFolder)
                        Box {
                            FileTreeRowItem(
                                row = row,
                                isOpen = isOpen,
                                gitStatus = gitStatusByPath[row.path],
                                folderHasChanges = row.isFolder && row.path in dirtyFolders,
                                onClick = {
                                    if (row.isFolder) {
                                        openFolders = if (isOpen) openFolders - row.path else openFolders + row.path
                                    } else {
                                        onNavigate(AppRoute.FileViewer(host.id, projectPath, row.path, null))
                                    }
                                },
                                onLongClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                    menuOpen = true
                                },
                            )
                            FileContextDropdown(
                                expanded = menuOpen,
                                target = target,
                                canMention = sessionRef != null || onMentionPath != null,
                                onDismiss = { menuOpen = false },
                                onNewFile = {
                                    val parent = if (row.isFolder) row.path else FilePath.folder(row.path)
                                    newItemRequest = NewItemRequest(parent, false)
                                },
                                onNewFolder = {
                                    val parent = if (row.isFolder) row.path else FilePath.folder(row.path)
                                    newItemRequest = NewItemRequest(parent, true)
                                },
                                onCopyPath = { copyAbsolutePath(row.path) },
                                onCopyRelative = {
                                    clipboard.setText(AnnotatedString(row.path))
                                    app.showToast(YuyuStrings.t("Path copied"))
                                },
                                onMention = { mentionInConversation(row.path) },
                                onInstallApk = if (!row.isFolder && ApkInstaller.isApkFile(target.path)) {
                                    { installApkItem(target) }
                                } else {
                                    null
                                },
                                onShare = { shareItem(target) },
                                onRename = {
                                    renameTarget = target
                                    renameDraft = FilePath.name(target.path)
                                },
                                onDelete = { deleteTarget = target },
                            )
                        }
                    }
                    if (fileList?.truncated == true) {
                        item(key = "truncated_notice") {
                            Text(
                                text = YuyuStrings.t("Showing first files only — use filter to find others"),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                            )
                        }
                    }
                }
            }
        }
    }

    // New File / New Folder modal bottom sheet
    val createReq = newItemRequest
    if (createReq != null) {
        ModalBottomSheet(
            onDismissRequest = { if (!crudBusy) newItemRequest = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            NewFileItemSheet(
                parentFolder = createReq.folderPath,
                isFolder = createReq.isFolder,
                existingPaths = fileList?.paths.orEmpty().toSet(),
                busy = crudBusy,
                onCancel = { newItemRequest = null },
                onCreate = { fullRelPath, folder ->
                    scope.launch {
                        crudBusy = true
                        runCatching {
                            host.client.createFile(projectPath, fullRelPath, folder = folder)
                            newItemRequest = null
                            FilePath.foldersAbove(fullRelPath).forEach { openFolders = openFolders + it }
                            loadFiles()
                            if (!folder) {
                                newFileDraftId = FileEditorDraftStore.newDraftId()
                                editingNewFile = fullRelPath
                            } else {
                                openFolders = openFolders + fullRelPath
                                app.showToast(YuyuStrings.t("Folder created"))
                            }
                        }.onFailure { err ->
                            app.showToast(err.message ?: YuyuStrings.t("Couldn't create item"))
                        }
                        crudBusy = false
                    }
                },
            )
        }
    }

    // Rename dialog
    val renaming = renameTarget
    if (renaming != null) {
        val trimmed = renameDraft.trim()
        val valid = trimmed.isNotEmpty() && '/' !in trimmed && '\\' !in trimmed && trimmed != FilePath.name(renaming.path)
        AlertDialog(
            onDismissRequest = { if (!crudBusy) renameTarget = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (renaming.isFolder) YuyuStrings.t("Rename folder") else YuyuStrings.t("Rename file"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                OutlinedTextField(
                    value = renameDraft,
                    onValueChange = { renameDraft = it },
                    singleLine = true,
                    placeholder = { Text(FilePath.name(renaming.path)) },
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(
                    enabled = valid && !crudBusy,
                    onClick = {
                        val parent = FilePath.folder(renaming.path)
                        val dest = if (parent.isEmpty()) trimmed else "$parent/$trimmed"
                        scope.launch {
                            crudBusy = true
                            runCatching {
                                host.client.renameFile(projectPath, renaming.path, dest)
                                renameTarget = null
                                loadFiles()
                                app.showToast(YuyuStrings.t("Renamed"))
                            }.onFailure { err ->
                                app.showToast(err.message ?: YuyuStrings.t("Rename failed"))
                            }
                            crudBusy = false
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Rename"), color = if (valid) colors.control else colors.disabled)
                }
            },
            dismissButton = {
                TextButton(enabled = !crudBusy, onClick = { renameTarget = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    // Delete to Trash confirmation dialog
    val deleting = deleteTarget
    if (deleting != null) {
        AlertDialog(
            onDismissRequest = { if (!crudBusy) deleteTarget = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.tf("Delete %@?", FilePath.name(deleting.path)),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = if (deleting.isFolder) {
                        YuyuStrings.t("This folder and everything in it will be moved to the Trash on the computer.")
                    } else {
                        YuyuStrings.t("This file will be moved to the Trash on the computer.")
                    },
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !crudBusy,
                    onClick = {
                        scope.launch {
                            crudBusy = true
                            try {
                                host.client.deleteFiles(projectPath, listOf(deleting.path), permanently = false)
                                deleteTarget = null
                                loadFiles()
                                app.showToast(YuyuStrings.t("Moved to Trash"))
                            } catch (e: HostRpcException) {
                                deleteTarget = null
                                if (e.isTrashUnavailable) {
                                    permanentDeleteTarget = deleting
                                } else {
                                    app.showToast(e.message ?: YuyuStrings.t("Delete failed"))
                                }
                            } catch (e: Throwable) {
                                deleteTarget = null
                                app.showToast(e.message ?: YuyuStrings.t("Delete failed"))
                            }
                            crudBusy = false
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(enabled = !crudBusy, onClick = { deleteTarget = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    // Permanent delete fallback when Trash is unavailable
    val permDeleting = permanentDeleteTarget
    if (permDeleting != null) {
        AlertDialog(
            onDismissRequest = { if (!crudBusy) permanentDeleteTarget = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.tf("Delete %@ for good?", FilePath.name(permDeleting.path)),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = YuyuStrings.t("Trash isn’t available on this volume. Deleting removes it permanently and can’t be undone."),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !crudBusy,
                    onClick = {
                        scope.launch {
                            crudBusy = true
                            runCatching {
                                host.client.deleteFiles(projectPath, listOf(permDeleting.path), permanently = true)
                                permanentDeleteTarget = null
                                loadFiles()
                                app.showToast(YuyuStrings.t("Deleted"))
                            }.onFailure { err ->
                                permanentDeleteTarget = null
                                app.showToast(err.message ?: YuyuStrings.t("Delete failed"))
                            }
                            crudBusy = false
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete for good"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(enabled = !crudBusy, onClick = { permanentDeleteTarget = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

@Composable
private fun NewFileItemSheet(
    parentFolder: String,
    isFolder: Boolean,
    existingPaths: Set<String>,
    busy: Boolean,
    onCancel: () -> Unit,
    onCreate: (fullRelPath: String, folder: Boolean) -> Unit,
) {
    val colors = Palette.colors
    var name by remember { mutableStateOf("") }
    val trimmed = name.trim().trimStart('/')
    val fullPath = if (parentFolder.isEmpty()) trimmed else "$parentFolder/$trimmed"
    val exists = trimmed.isNotEmpty() && fullPath in existingPaths
    val invalid = trimmed.isEmpty() || trimmed.contains("..") || trimmed.contains('\\') || exists

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .imePadding()
            .padding(horizontal = 20.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = if (isFolder) YuyuStrings.t("New folder") else YuyuStrings.t("New file"),
            style = YuyuType.navTitle,
            color = colors.ink,
        )
        if (parentFolder.isNotEmpty()) {
            Text(
                text = YuyuStrings.tf("In %@", parentFolder),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            singleLine = true,
            label = { Text(if (isFolder) YuyuStrings.t("Folder name") else YuyuStrings.t("File name")) },
            placeholder = { Text(if (isFolder) "components" else "notes.md") },
            isError = exists,
            supportingText = if (exists) {
                { Text(YuyuStrings.t("An item with this name already exists"), color = colors.dangerStrong) }
            } else {
                null
            },
            modifier = Modifier.fillMaxWidth(),
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            YuyuButton(
                text = YuyuStrings.t("Cancel"),
                style = YuyuButtonStyle.Subtle,
                enabled = !busy,
                onClick = onCancel,
                modifier = Modifier.weight(1f),
            )
            YuyuButton(
                text = YuyuStrings.t("Create"),
                style = YuyuButtonStyle.Primary,
                enabled = !invalid && !busy,
                onClick = { onCreate(fullPath, isFolder) },
                modifier = Modifier.weight(1f),
            )
        }
        Spacer(Modifier.height(8.dp))
    }
}

@Composable
private fun FileContextDropdown(
    expanded: Boolean,
    target: PendingFileTarget,
    canMention: Boolean,
    onDismiss: () -> Unit,
    onNewFile: () -> Unit,
    onNewFolder: () -> Unit,
    onCopyPath: () -> Unit,
    onCopyRelative: () -> Unit,
    onMention: () -> Unit,
    onInstallApk: (() -> Unit)? = null,
    onShare: () -> Unit,
    onRename: () -> Unit,
    onDelete: () -> Unit,
) {
    val colors = Palette.colors
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        modifier = Modifier.background(colors.card),
    ) {
        if (target.isFolder) {
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("New file"), style = YuyuType.body, color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.FileAdd, size = 16.dp, tint = colors.iconInk) },
                onClick = { onDismiss(); onNewFile() },
            )
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("New folder"), style = YuyuType.body, color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.FolderAdd, size = 16.dp, tint = colors.iconInk) },
                onClick = { onDismiss(); onNewFolder() },
            )
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        }
        if (canMention && !target.isFolder) {
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Mention in the conversation"), style = YuyuType.body, color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.At, size = 16.dp, tint = colors.control) },
                onClick = { onDismiss(); onMention() },
            )
        }
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("Copy path"), style = YuyuType.body, color = colors.ink) },
            leadingIcon = { YuyuIconView(icon = YuyuIcon.Copy, size = 16.dp, tint = colors.iconInk) },
            onClick = { onDismiss(); onCopyPath() },
        )
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("Copy relative path"), style = YuyuType.body, color = colors.ink) },
            leadingIcon = { YuyuIconView(icon = YuyuIcon.Link, size = 16.dp, tint = colors.iconInk) },
            onClick = { onDismiss(); onCopyRelative() },
        )
        if (!target.isFolder && onInstallApk != null) {
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Install app"), style = YuyuType.body, color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Package, size = 16.dp, tint = colors.control) },
                onClick = { onDismiss(); onInstallApk() },
            )
        }
        DropdownMenuItem(
            text = {
                Text(
                    text = if (target.isFolder) YuyuStrings.t("Download as ZIP…") else YuyuStrings.t("Share…"),
                    style = YuyuType.body,
                    color = colors.ink,
                )
            },
            leadingIcon = {
                YuyuIconView(
                    icon = if (target.isFolder) YuyuIcon.Archive else YuyuIcon.Share,
                    size = 16.dp,
                    tint = colors.iconInk,
                )
            },
            onClick = { onDismiss(); onShare() },
        )
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("Rename"), style = YuyuType.body, color = colors.ink) },
            leadingIcon = { YuyuIconView(icon = YuyuIcon.Rename, size = 16.dp, tint = colors.iconInk) },
            onClick = { onDismiss(); onRename() },
        )
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("Delete"), style = YuyuType.body, color = colors.dangerStrong) },
            leadingIcon = { YuyuIconView(icon = YuyuIcon.Trash, size = 16.dp, tint = colors.dangerStrong) },
            onClick = { onDismiss(); onDelete() },
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FileTreeRowItem(
    row: FileTree.Row,
    isOpen: Boolean,
    gitStatus: ChangeStatus?,
    folderHasChanges: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
) {
    val colors = Palette.colors
    val indent = (14 + row.depth * 18).dp
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
            .padding(start = indent, end = 16.dp, top = 9.dp, bottom = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (row.isFolder) {
            YuyuIconView(
                icon = if (isOpen) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                size = 14.dp,
                tint = colors.ink3,
            )
            YuyuIconView(
                icon = if (isOpen) YuyuIcon.FolderOpen else YuyuIcon.Folder,
                size = 18.dp,
                tint = if (folderHasChanges) colors.warning else colors.control,
            )
        } else {
            Spacer(Modifier.width(14.dp))
            YuyuIconView(
                icon = fileIconForPath(row.path),
                size = 18.dp,
                tint = gitStatus?.let { gitStatusColor(it, colors) } ?: colors.iconInk,
            )
        }

        Text(
            text = FilePath.name(row.path),
            style = YuyuType.rowTitle.copy(fontWeight = if (row.isFolder) FontWeight.Medium else FontWeight.Normal),
            color = if (gitStatus == ChangeStatus.DELETED) colors.ink3 else colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )

        if (gitStatus != null) {
            GitStatusBadge(status = gitStatus)
        } else if (folderHasChanges) {
            Box(
                modifier = Modifier
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(colors.warning),
            )
        }
    }
}

@Composable
private fun ContentMatchLineRow(
    match: FileMatch,
    query: String,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val highlighted = remember(match.text, query, colors.isDark) {
        val trimmed = match.text.trim()
        buildAnnotatedString {
            append(trimmed)
            if (query.isNotEmpty()) {
                val style = SpanStyle(background = colors.searchMark, fontWeight = FontWeight.SemiBold)
                for (span in findCaseInsensitiveMatchSpans(trimmed, listOf(query), Locale.ROOT)) {
                    addStyle(style, span.start, span.end)
                }
            }
        }
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 7.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuTag(
            text = "${match.line}",
            color = colors.control,
            background = colors.controlTint,
        )
        Text(
            text = highlighted,
            style = YuyuType.code,
            color = colors.ink2,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
    }
    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 52.dp))
}

private fun isHiddenPath(path: String): Boolean =
    path.split('/').any { seg -> seg.startsWith(".") && seg.length > 1 }

// ============================================================================
// Syntax-Highlighted File Viewer, Media/Video Preview & Floating Edit Capsule
// ============================================================================

/**
 * Project file viewer with syntax highlighting, Git gutter marks (`CodeChanges`),
 * Markdown/HTML/SVG preview toggle, floating bottom glass capsule (`Changes` / `Edit`),
 * inline monospace [FileEditorScreen], zoomable image preview, landscape video playback, and download/share.
 */
@Composable
fun FileViewerScreen(
    app: AppModel,
    host: HostModel,
    projectPath: String,
    filePath: String,
    initialLine: Int? = null,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    startInEditMode: Boolean = false,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    val isOnline = rememberOnline(host)

    val viewerTarget = remember(projectPath, filePath) {
        resolveFileViewerTarget(projectPath = projectPath, filePath = filePath)
    }
    val effectiveProjectPath = (viewerTarget as? FileViewerTarget.Valid)?.projectPath ?: projectPath
    val effectiveFilePath = (viewerTarget as? FileViewerTarget.Valid)?.relativePath ?: filePath
    val targetKey = remember(host.id, effectiveProjectPath, effectiveFilePath) {
        Triple(host.id, effectiveProjectPath, effectiveFilePath)
    }
    val loadCoordinator = remember { FilePreviewLoadCoordinator() }

    var content by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<FileContent?>(null) }
    var imageBitmap by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<ImageBitmap?>(null) }
    var imageBytes by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<ByteArray?>(null) }
    var localMediaFile by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<File?>(null) }
    var mediaError by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<String?>(null) }
    var svgMediaText by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<String?>(null) }
    var codeChanges by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf(CodeChanges()) }
    var hasGitDiff by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf(false) }
    var loading by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf(true) }
    var downloadingFile by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf(false) }
    var downloadedApk by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<DownloadedApkRecord?>(null) }
    var apkDownloadProgress by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<Pair<Long, Long>?>(null) }
    var apkError by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<String?>(null) }
    var errorText by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<String?>(null) }
    var editing by rememberSaveable(host.id, effectiveProjectPath, effectiveFilePath) {
        mutableStateOf(startInEditMode)
    }
    var editorDraftId by rememberSaveable(host.id, effectiveProjectPath, effectiveFilePath) {
        mutableStateOf(if (startInEditMode) FileEditorDraftStore.newDraftId() else null)
    }
    val editorDraftStore = app.fileEditorDrafts

    val page = host to targetKey
    val currentPage = rememberUpdatedState(page)
    fun onThisPage() = scope.isActive && currentPage.value == page

    fun shareExistingOrDownloadFile(preferOpen: Boolean) {
        if (viewerTarget is FileViewerTarget.Invalid) {
            app.showToast(YuyuStrings.t(viewerTarget.messageKey))
            return
        }
        if (downloadingFile) return
        val existingApk = downloadedApk
        if (!preferOpen && existingApk != null && existingApk.file.isFile) {
            runCatching {
                shareOrOpenExportedFile(context, existingApk.file, existingApk.mimeType, preferOpen = false)
            }.onFailure { err ->
                app.showToast(err.message ?: YuyuStrings.t("Unable to share file"))
            }
            return
        }
        if (!host.isOnline) {
            app.showToast(YuyuStrings.t("Computer is offline"))
            return
        }
        scope.launch {
            downloadingFile = true
            runFileDownload(host.state.value.name, app::downloadToast, ::onThisPage, { shareExistingOrDownloadFile(preferOpen) }) {
                val (file, _, mime) = host.client.downloadFileToDir(
                    cacheRoot = context.serverCacheDir,
                    path = effectiveFilePath,
                    projectPath = effectiveProjectPath,
                    hostId = host.id,
                )
                shareOrOpenExportedFile(context, file, mime, preferOpen = preferOpen)
            }
            downloadingFile = false
        }
    }

    fun downloadAndShareFile(preferOpen: Boolean) = shareExistingOrDownloadFile(preferOpen)

    fun downloadApkForInstallOrShare() {
        if (viewerTarget is FileViewerTarget.Invalid) {
            val message = YuyuStrings.t(viewerTarget.messageKey)
            apkError = message
            app.showToast(message)
            return
        }
        if (downloadingFile) return
        scope.launch {
            downloadingFile = true
            apkError = null
            apkDownloadProgress = null
            runCatching {
                val (file, name, mime) = host.client.downloadFileToDir(
                    cacheRoot = context.serverCacheDir,
                    path = effectiveFilePath,
                    projectPath = effectiveProjectPath,
                    hostId = host.id,
                    onProgress = { received, total ->
                        scope.launch { apkDownloadProgress = received to total }
                    },
                )
                val resolvedMime = mime.takeIf { ApkInstaller.isApkMimeType(it) } ?: ApkInstaller.APK_MIME_TYPE
                val validation = withContext(Dispatchers.IO) {
                    ApkInstaller.validateApkFile(
                        file = file,
                        allowedRoots = listOf(context.serverCacheDir),
                        mimeType = resolvedMime,
                        requireApkArchive = true,
                    )
                }
                when (validation) {
                    is ApkValidationResult.Valid -> {
                        downloadedApk = DownloadedApkRecord(
                            file = validation.canonicalFile,
                            displayName = name,
                            mimeType = resolvedMime,
                            sizeBytes = validation.sizeBytes,
                        )
                    }
                    is ApkValidationResult.Invalid -> {
                        downloadedApk = null
                        apkError = validation.message
                        app.showToast(validation.message)
                    }
                }
            }.onFailure { err ->
                val message = downloadError(err, host.state.value.name)
                apkError = message
                app.showToast(message)
            }
            apkDownloadProgress = null
            downloadingFile = false
        }
    }

    fun installDownloadedApk() {
        val apk = downloadedApk
        if (apk == null || !apk.file.isFile) {
            downloadedApk = null
            val message = ApkInstaller.failureMessage(ApkInstallFailureReason.FILE_MISSING)
            apkError = message
            app.showToast(message)
            return
        }
        apkError = null
        app.apkInstaller.requestInstall(
            file = apk.file,
            displayName = apk.displayName,
            mimeType = apk.mimeType,
        )
    }

    val previewKind = remember(effectiveFilePath) { filePreviewKind(effectiveFilePath) }
    var showPreview by remember(effectiveFilePath, initialLine, previewKind) {
        mutableStateOf(
            previewKind != null && initialLine == null && app.preferFilePreview(previewKind),
        )
    }
    var previewFailureReason by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<String?>(null) }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }
    var viewingImages by remember(host.id, effectiveProjectPath, effectiveFilePath) { mutableStateOf<Pair<List<ViewerImage>, Int>?>(null) }

    fun handlePreviewLink(url: String) {
        when (
            val decision = routeLinkTap(
                rawUrl = url,
                projectPath = effectiveProjectPath,
                relativeToFile = effectiveFilePath,
                allowOutOfProjectMedia = false,
            )
        ) {
            is LinkTapDecision.OpenProjectFile -> {
                onNavigate(AppRoute.FileViewer(host.id, decision.projectPath ?: effectiveProjectPath, decision.relativePath, decision.line))
            }
            is LinkTapDecision.OpenMediaImage -> {
                val viewerImage = createRemoteMediaViewerImage(
                    host = host,
                    projectPath = decision.projectPath ?: effectiveProjectPath,
                    path = decision.path,
                    title = decision.title,
                    sessionId = null,
                )
                viewingImages = listOf(viewerImage) to 0
            }
            is LinkTapDecision.OpenMediaFile -> {
                app.showToast(YuyuStrings.t("This file is outside the project."))
            }
            is LinkTapDecision.OpenYuyuUri -> {
                app.handleIncomingUri(Uri.parse(decision.uri), preferredHostId = host.id)
            }
            is LinkTapDecision.ConfirmExternalUrl -> {
                pendingExternalUrl = decision.url
            }
            is LinkTapDecision.ShowNotice -> {
                app.showToast(YuyuStrings.t(decision.messageKey))
            }
            LinkTapDecision.Ignore -> Unit
        }
    }

    fun loadFile(silent: Boolean = false) {
        if (viewerTarget is FileViewerTarget.Invalid) {
            loadCoordinator.reset(targetKey)
            if (!silent) {
                errorText = YuyuStrings.t(viewerTarget.messageKey)
            }
            loading = false
            return
        }
        loadCoordinator.launchLoad(
            scope = scope,
            targetKey = targetKey,
            silent = silent,
            onStart = {
                if (!silent) {
                    loading = true
                    errorText = null
                    previewFailureReason = null
                    svgMediaText = null
                    localMediaFile = null
                    downloadedApk = null
                    apkDownloadProgress = null
                    apkError = null
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
            },
            readContent = {
                host.client.readFile(effectiveProjectPath, effectiveFilePath)
            },
            onContentLoaded = { loaded, keepInlineDiff ->
                if (silent && loaded != content) {
                    downloadedApk = null
                    apkError = null
                }
                content = loaded
                if (loaded !is FileContent.Text || !keepInlineDiff) {
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
                if (loaded is FileContent.Media) {
                    when (loaded.media.kind) {
                        MediaKind.IMAGE -> {
                            val read = runCatchingActive { host.client.readMedia(effectiveProjectPath, effectiveFilePath) }.getOrNull()
                            if (read is MediaRead.Granted) {
                                imageBytes = read.bytes
                                if (previewKind == FilePreviewKind.SVG || loaded.media.mimeType.equals("image/svg+xml", ignoreCase = true)) {
                                    val decodedSvg = withContext(Dispatchers.Default) {
                                        decodeUtf8SvgOrNull(read.bytes)
                                    }
                                    if (decodedSvg != null) {
                                        svgMediaText = decodedSvg
                                    }
                                } else {
                                    imageBitmap = withContext(Dispatchers.Default) {
                                        BitmapFactory.decodeByteArray(read.bytes, 0, read.bytes.size)?.asImageBitmap()
                                    }
                                }
                            }
                        }
                        MediaKind.VIDEO, MediaKind.AUDIO -> {
                            mediaError = null
                            val downloaded = runCatchingActive {
                                host.client.downloadFileToDir(
                                    cacheRoot = context.serverCacheDir,
                                    path = effectiveFilePath,
                                    projectPath = effectiveProjectPath,
                                    hostId = host.id,
                                ).first
                            }.onFailure { err ->
                                mediaError = if (err is HostRpcException) failureWords(err, host.state.value.name)
                                else YuyuStrings.t("Download failed")
                            }.getOrNull()
                            localMediaFile = downloaded
                        }
                        else -> Unit
                    }
                }
            },
            fetchInlineDiff = {
                val diff = loadFilePreviewDiff(
                    projectRelativePath = effectiveFilePath,
                    fetchFileDiff = { path, oldPath ->
                        runCatchingActive {
                            host.client.fileDiff(effectiveProjectPath, path, oldPath = oldPath)
                        }.getOrNull()
                    },
                    fetchGitStatus = {
                        runCatchingActive { host.client.gitStatus(effectiveProjectPath) }.getOrNull()
                    },
                    fetchGitChanges = {
                        runCatchingActive { host.client.gitChanges(effectiveProjectPath) }.getOrDefault(emptyList())
                    },
                )
                computeFilePreviewInlineDiff(diff)
            },
            onInlineDiffLoaded = { inlineDiff ->
                hasGitDiff = inlineDiff.hasGitDiff
                codeChanges = inlineDiff.codeChanges
            },
            onFailure = { err ->
                if (!silent) errorText = err.message ?: YuyuStrings.t("Couldn't open this file")
            },
            onBodyFinished = {
                loading = false
            },
            canRunPendingExternalReload = { !editing },
            onPendingExternalReload = { loadFile(silent = true) },
        )
    }

    DisposableEffect(targetKey) {
        onDispose { loadCoordinator.reset() }
    }

    LaunchedEffect(targetKey) {
        loadFile(silent = false)
    }

    // Auto-reload when the file changes externally on the computer while viewing (not editing)
    LaunchedEffect(host.id, effectiveProjectPath, effectiveFilePath, editing) {
        if (editing || viewerTarget is FileViewerTarget.Invalid) return@LaunchedEffect
        host.channel.events.collect { raw ->
            val type = raw.payload.str("type") ?: raw.name
            if (type == "git.changed" && !editing) {
                if (loadCoordinator.onExternalChange(targetKey, canReloadNow = !loading && content != null)) {
                    loadFile(silent = true)
                }
            }
        }
    }

    var savedWhileEditing by remember(host.id, effectiveProjectPath, effectiveFilePath, editing) { mutableStateOf(false) }
    val textContent = content as? FileContent.Text
    val activeDraftId = if (editing) {
        editorDraftId ?: FileEditorDraftStore.newDraftId().also { editorDraftId = it }
    } else {
        null
    }
    val hasOfflineRestorableDraft = editing &&
        textContent == null &&
        !loading &&
        activeDraftId != null &&
        remember(activeDraftId, host.id, effectiveProjectPath, effectiveFilePath, loading) {
            editorDraftStore.hasMatchingDraft(activeDraftId, host.id, effectiveProjectPath, effectiveFilePath)
        }
    if (editing && (textContent != null || hasOfflineRestorableDraft)) {
        FileEditorScreen(
            app = app,
            host = host,
            projectPath = effectiveProjectPath,
            filePath = effectiveFilePath,
            initialText = textContent?.text.orEmpty(),
            initialVersion = textContent?.version,
            codeChanges = codeChanges,
            draftId = activeDraftId,
            hostLoaded = textContent != null,
            reloadsOnRecreation = true,
            onSaved = { updatedText, newVersion, closeEditor ->
                val currentText = content as? FileContent.Text ?: textContent
                if (currentText != null) {
                    content = currentText.copy(
                        text = updatedText,
                        version = newVersion,
                        size = updatedText.toByteArray(Charsets.UTF_8).size,
                    )
                }
                if (!loadCoordinator.keepInlineDiffForText(updatedText)) {
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
                if (closeEditor) {
                    editing = false
                    editorDraftId = null
                    loadFile(silent = true)
                } else {
                    savedWhileEditing = true
                }
            },
            onDismiss = {
                val needsRefresh = savedWhileEditing
                editing = false
                editorDraftId = null
                if (needsRefresh) {
                    loadFile(silent = true)
                }
            },
        )
        return
    }

    val fileName = remember(effectiveFilePath) { FilePath.name(effectiveFilePath.replace('\\', '/')) }
    val folderSubtitle = remember(effectiveFilePath, effectiveProjectPath) {
        FilePath.folder(effectiveFilePath.replace('\\', '/'))
            .ifEmpty { effectiveProjectPath.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\') }
    }
    val mediaContent = content as? FileContent.Media
    val isApkFile = remember(effectiveFilePath, mediaContent) {
        ApkInstaller.isApkFile(effectiveFilePath, mediaContent?.media?.mimeType)
    }
    val effectiveSourceText = textContent?.text ?: svgMediaText
    val effectiveSizeBytes = textContent?.size ?: mediaContent?.media?.size
    val maxPreviewBytes = previewKind?.let(FilePreviewLimits::maxBytesFor)
    val previewLimitMessage = if (
        maxPreviewBytes != null &&
        effectiveSizeBytes != null &&
        effectiveSizeBytes > maxPreviewBytes
    ) {
        YuyuStrings.tf(
            "File is too large for web preview (%@, limit %@). Showing source instead.",
            formatByteSize(effectiveSizeBytes),
            formatByteSize(maxPreviewBytes),
        )
    } else {
        null
    }
    val exceedsPreviewLimit = previewLimitMessage != null
    val canTogglePreview = previewKind != null && effectiveSourceText != null
    val isPreviewRendered = canTogglePreview && showPreview && !exceedsPreviewLimit && previewFailureReason == null
    val isPlayableMedia = mediaContent?.media?.kind == MediaKind.VIDEO || mediaContent?.media?.kind == MediaKind.AUDIO

    AllowLandscapeEffect(enabled = (isPreviewRendered && previewKind != FilePreviewKind.MARKDOWN) || isPlayableMedia)

    val canEdit = textContent?.editable == true
    val showBottomCapsule = !loading && errorText == null && (canEdit || hasGitDiff)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .navigationBarsPadding(),
    ) {
        SecondaryTopBar(
            title = fileName,
            subtitle = folderSubtitle,
            onBack = onBack,
            trailing = {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (previewKind != null && effectiveSourceText != null) {
                        Text(
                            text = if (isPreviewRendered) YuyuStrings.t("Source (code)") else YuyuStrings.t("Preview"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.primaryInk,
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(colors.primaryBg)
                                .clickable {
                                    if (!isPreviewRendered && previewLimitMessage != null) {
                                        app.showToast(previewLimitMessage)
                                    } else {
                                        val nextPreview = !isPreviewRendered
                                        if (nextPreview) previewFailureReason = null
                                        showPreview = nextPreview
                                        app.setPreferFilePreview(previewKind, nextPreview)
                                    }
                                }
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                        )
                    }
                    val canShareFile = !downloadingFile && (isOnline || downloadedApk?.file?.isFile == true)
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .background(colors.card)
                            .border(0.5.dp, colors.line, CircleShape)
                            .clickable(enabled = canShareFile) { downloadAndShareFile(preferOpen = false) },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(
                            icon = YuyuIcon.Share,
                            size = 16.dp,
                            tint = if (canShareFile) colors.ink else colors.disabled,
                        )
                    }
                }
            },
        )

        // Compact metadata bar
        val detectedLang = remember(effectiveFilePath) { CodeLanguage.fromPath(effectiveFilePath) }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.subtle)
                .padding(horizontal = 14.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = detectedLang?.id?.uppercase(Locale.ROOT) ?: FilePath.name(effectiveFilePath.replace('\\', '/')).substringAfterLast('.', "FILE").uppercase(Locale.ROOT),
                style = YuyuType.tag,
                color = colors.ink3,
            )
            if (effectiveSizeBytes != null) {
                Text(
                    text = formatByteSize(effectiveSizeBytes),
                    style = YuyuType.tag,
                    color = colors.faint,
                )
            }
            Spacer(Modifier.weight(1f))
            Text(
                text = YuyuStrings.t("Copy path"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                color = colors.ink2,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable {
                        val fullPath = FilePath.joinHostPath(effectiveProjectPath, effectiveFilePath)
                        clipboard.setText(AnnotatedString(fullPath))
                        app.showToast(YuyuStrings.t("Path copied"))
                    }
                    .padding(horizontal = 6.dp, vertical = 3.dp),
            )
            if (effectiveSourceText != null) {
                Text(
                    text = YuyuStrings.t("Copy all"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = colors.control,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable {
                            clipboard.setText(AnnotatedString(effectiveSourceText))
                            app.showToast(YuyuStrings.t("Copied"))
                        }
                        .padding(horizontal = 6.dp, vertical = 3.dp),
                )
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            when {
                loading -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        DotMatrix(size = 20.dp, color = colors.ink3, animated = true)
                    }
                }
                errorText != null -> {
                    Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuIconView(icon = YuyuIcon.Alert, size = 32.dp, tint = colors.faint)
                            SelectionContainer {
                                Text(text = errorText.orEmpty(), style = YuyuType.body, color = colors.ink3)
                            }
                            YuyuButton(
                                text = YuyuStrings.t("Try again"),
                                compact = true,
                                enabled = !loading && isOnline,
                                onClick = { loadFile(silent = false) },
                            )
                        }
                    }
                }
                effectiveSourceText != null -> {
                    val fallbackReason = when {
                        !showPreview -> null
                        previewLimitMessage != null -> previewLimitMessage
                        previewFailureReason != null ->
                            YuyuStrings.tf(
                                "Preview could not be rendered (%@). Showing source instead.",
                                previewFailureReason.orEmpty(),
                            )
                        else -> null
                    }

                    if (isPreviewRendered && previewKind == FilePreviewKind.MARKDOWN) {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .verticalScroll(rememberScrollState())
                                .padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = if (showBottomCapsule) 84.dp else 20.dp),
                        ) {
                            YuyuMarkdown(
                                markdown = effectiveSourceText,
                                onLinkClick = ::handlePreviewLink,
                            )
                        }
                    } else if (isPreviewRendered && (previewKind == FilePreviewKind.HTML || previewKind == FilePreviewKind.SVG)) {
                        FilePreviewWebView(
                            kind = previewKind,
                            host = host,
                            projectPath = effectiveProjectPath,
                            filePath = effectiveFilePath,
                            sourceText = effectiveSourceText,
                            onNavigateLink = { nav ->
                                when (nav) {
                                    is PreviewNavigationDecision.OpenProjectFile -> {
                                        onNavigate(AppRoute.FileViewer(host.id, effectiveProjectPath, nav.relativePath, null))
                                    }
                                    is PreviewNavigationDecision.OpenYuyuUri -> {
                                        app.handleIncomingUri(Uri.parse(nav.uri), preferredHostId = host.id)
                                    }
                                    is PreviewNavigationDecision.ConfirmExternalUrl -> {
                                        pendingExternalUrl = nav.url
                                    }
                                    PreviewNavigationDecision.AllowInPageAnchor,
                                    PreviewNavigationDecision.Block,
                                    -> Unit
                                }
                            },
                            onRenderFailed = { reason ->
                                previewFailureReason = reason
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else {
                        Column(modifier = Modifier.fillMaxSize()) {
                            if (fallbackReason != null) {
                                FilePreviewFallbackBanner(
                                    reason = fallbackReason,
                                    canRetry = !exceedsPreviewLimit && previewFailureReason != null,
                                    onRetry = { previewFailureReason = null },
                                )
                            }
                            HighlightedCodeScroller(
                                code = effectiveSourceText,
                                language = detectedLang,
                                codeChanges = codeChanges,
                                initialLine = initialLine,
                                targetKey = targetKey,
                                bottomPadding = if (showBottomCapsule) 84.dp else 16.dp,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .weight(1f),
                            )
                        }
                    }
                }
                mediaContent != null -> {
                    val media = mediaContent.media
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(if (media.kind == MediaKind.VIDEO) Color.Black else colors.desk)
                            .padding(if (media.kind == MediaKind.VIDEO) 0.dp else 16.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        when {
                            imageBitmap != null -> {
                                Image(
                                    bitmap = imageBitmap!!,
                                    contentDescription = media.name,
                                    contentScale = ContentScale.Fit,
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .clickable {
                                            val bytes = imageBytes
                                            if (bytes != null) {
                                                viewingImages = listOf(
                                                    ViewerImage(
                                                        id = effectiveFilePath,
                                                        mimeType = media.mimeType,
                                                        title = media.name,
                                                        bytes = bytes,
                                                        load = { bytes },
                                                    ),
                                                ) to 0
                                            }
                                        },
                                )
                            }
                            (media.kind == MediaKind.VIDEO || media.kind == MediaKind.AUDIO) && localMediaFile != null -> {
                                InlineMediaPlayer(
                                    file = localMediaFile!!,
                                    isAudio = media.kind == MediaKind.AUDIO,
                                    title = media.name,
                                    subtitle = "${media.mimeType} · ${formatByteSize(media.size)}",
                                    onSaveOrShare = { downloadAndShareFile(preferOpen = false) },
                                )
                            }
                            else -> {
                                if (isApkFile) {
                                    ApkFileActionPane(
                                        fileName = media.name,
                                        remoteSizeBytes = media.size.toLong(),
                                        isOnline = isOnline,
                                        downloading = downloadingFile,
                                        downloadProgress = apkDownloadProgress,
                                        downloadedApk = downloadedApk,
                                        errorMessage = apkError,
                                        onDownload = { downloadApkForInstallOrShare() },
                                        onInstall = { installDownloadedApk() },
                                        onShare = { shareExistingOrDownloadFile(preferOpen = false) },
                                    )
                                } else {
                                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                        Text(text = media.name, style = YuyuType.rowTitle, color = colors.ink)
                                        Spacer(Modifier.height(4.dp))
                                        Text(
                                            text = "${media.mimeType} · ${formatByteSize(media.size)}",
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                        mediaError?.let { message ->
                                            Spacer(Modifier.height(10.dp))
                                            Text(text = message, style = YuyuType.facts, color = colors.dangerStrong)
                                            Spacer(Modifier.height(10.dp))
                                            YuyuButton(
                                                text = YuyuStrings.t("Try again"),
                                                compact = true,
                                                enabled = !downloadingFile && !loading && isOnline,
                                                onClick = { loadFile() },
                                            )
                                        }
                                        Spacer(Modifier.height(10.dp))
                                        YuyuButton(
                                            text = if (downloadingFile) YuyuStrings.t("Downloading…") else YuyuStrings.t("Download / Open"),
                                            compact = true,
                                            enabled = !downloadingFile && isOnline,
                                            onClick = { downloadAndShareFile(preferOpen = true) },
                                        )
                                        if (!isOnline) {
                                            Spacer(Modifier.height(6.dp))
                                            Text(
                                                text = YuyuStrings.t("Computer is offline"),
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                content is FileContent.Binary -> {
                    val bin = content as FileContent.Binary
                    Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        if (isApkFile) {
                            ApkFileActionPane(
                                fileName = fileName,
                                remoteSizeBytes = bin.size.toLong(),
                                isOnline = isOnline,
                                downloading = downloadingFile,
                                downloadProgress = apkDownloadProgress,
                                downloadedApk = downloadedApk,
                                errorMessage = apkError,
                                onDownload = { downloadApkForInstallOrShare() },
                                onInstall = { installDownloadedApk() },
                                onShare = { shareExistingOrDownloadFile(preferOpen = false) },
                            )
                        } else {
                            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                YuyuIconView(icon = YuyuIcon.File, size = 32.dp, tint = colors.faint)
                                Text(text = YuyuStrings.t("Binary file"), style = YuyuType.navTitle, color = colors.ink)
                                Text(text = formatByteSize(bin.size), style = YuyuType.facts, color = colors.ink3)
                                YuyuButton(
                                    text = if (downloadingFile) YuyuStrings.t("Downloading…") else YuyuStrings.t("Download / Open"),
                                    compact = true,
                                    enabled = !downloadingFile && isOnline,
                                    onClick = { downloadAndShareFile(preferOpen = true) },
                                )
                                if (!isOnline) {
                                    Text(
                                        text = YuyuStrings.t("Computer is offline"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                        }
                    }
                }
                content is FileContent.TooLarge -> {
                    val large = content as FileContent.TooLarge
                    Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        if (isApkFile) {
                            ApkFileActionPane(
                                fileName = fileName,
                                remoteSizeBytes = large.size.toLong(),
                                isOnline = isOnline,
                                downloading = downloadingFile,
                                downloadProgress = apkDownloadProgress,
                                downloadedApk = downloadedApk,
                                errorMessage = apkError,
                                onDownload = { downloadApkForInstallOrShare() },
                                onInstall = { installDownloadedApk() },
                                onShare = { shareExistingOrDownloadFile(preferOpen = false) },
                            )
                        } else {
                            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                YuyuIconView(icon = YuyuIcon.AlertCircle, size = 32.dp, tint = colors.warning)
                                SelectionContainer {
                                    Column(
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Text(text = YuyuStrings.t("File is too large to preview"), style = YuyuType.navTitle, color = colors.ink)
                                        Text(
                                            text = YuyuStrings.tf("%@ (limit %@)", formatByteSize(large.size), formatByteSize(large.limit)),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                }
                                YuyuButton(
                                    text = if (downloadingFile) YuyuStrings.t("Downloading…") else YuyuStrings.t("Download file"),
                                    compact = true,
                                    enabled = !downloadingFile && isOnline,
                                    onClick = { downloadAndShareFile(preferOpen = false) },
                                )
                                if (!isOnline) {
                                    Text(
                                        text = YuyuStrings.t("Computer is offline"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                        }
                    }
                }
                else -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Text(text = YuyuStrings.t("Unsupported file format"), style = YuyuType.body, color = colors.ink3)
                    }
                }
            }

            // Floating bottom glass capsule: Changes | Edit (hi-fi D3)
            if (showBottomCapsule) {
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 16.dp)
                        .yuyuGlass(shape = CircleShape, style = YuyuGlassStyle.Surface)
                        .padding(horizontal = 6.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (hasGitDiff) {
                        Row(
                            modifier = Modifier
                                .clip(CircleShape)
                                .clickable { onNavigate(AppRoute.DiffViewer(host.id, effectiveProjectPath, effectiveFilePath)) }
                                .padding(horizontal = 14.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.GitCompare, size = 15.dp, tint = colors.ink)
                            Text(
                                text = YuyuStrings.t("Changes"),
                                style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink,
                            )
                        }
                    }
                    if (canEdit) {
                        Row(
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(colors.primaryBg)
                                .clickable {
                                    if (editorDraftId == null) {
                                        editorDraftId = FileEditorDraftStore.newDraftId()
                                    }
                                    editing = true
                                }
                                .padding(horizontal = 16.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Edit, size = 15.dp, tint = colors.primaryInk)
                            Text(
                                text = YuyuStrings.t("Edit"),
                                style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.primaryInk,
                            )
                        }
                    }
                }
            }
        }
    }

    val gallery = viewingImages
    if (gallery != null) {
        ImageViewerDialog(
            images = gallery.first,
            startIndex = gallery.second,
            title = YuyuStrings.t("Image"),
            onShare = { bytes, mimeType -> scope.launch { shareImage(context, bytes, mimeType) } },
            onDismiss = { viewingImages = null },
        )
    }

    if (pendingExternalUrl != null) {
        val url = pendingExternalUrl!!
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(context, url) { app.showToast(YuyuStrings.t("Cannot open link")) }
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

/** Native Android media player for remote project video & audio files (supports landscape rotation & save/share). */
@Composable
internal fun InlineMediaPlayer(
    file: File,
    isAudio: Boolean,
    title: String,
    subtitle: String,
    onSaveOrShare: () -> Unit,
) {
    val colors = Palette.colors
    var videoViewRef by remember(file, isAudio) { mutableStateOf<FocusManagedVideoView?>(null) }

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) {
                videoViewRef?.onHostStopped()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    DisposableEffect(file, isAudio) {
        onDispose {
            runCatching { videoViewRef?.stopPlayback() }
            videoViewRef?.releaseAudioFocus()
            videoViewRef = null
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        if (isAudio) {
            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(64.dp)
                        .clip(RoundedCornerShape(18.dp))
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Music, size = 30.dp, tint = colors.ink2)
                }
                Text(text = title, style = YuyuType.navTitle, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(text = subtitle, style = YuyuType.facts, color = colors.ink3)
                key(file, isAudio) {
                    AndroidView(
                        factory = { ctx ->
                            FocusManagedVideoView(context = ctx, isVideo = false).apply {
                                val controller = MediaController(ctx)
                                controller.setAnchorView(this)
                                setMediaController(controller)
                                setVideoPath(file.absolutePath)
                                setOnPreparedListener { start() }
                                videoViewRef = this
                            }
                        },
                        onRelease = { it.stopPlayback() },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(64.dp),
                    )
                }
            }
        } else {
            key(file, isAudio) {
                AndroidView(
                    factory = { ctx ->
                        FocusManagedVideoView(context = ctx, isVideo = true).apply {
                            val controller = MediaController(ctx)
                            controller.setAnchorView(this)
                            setMediaController(controller)
                            setVideoPath(file.absolutePath)
                            setOnPreparedListener { mp ->
                                mp.isLooping = false
                                start()
                            }
                            videoViewRef = this
                        }
                    },
                    onRelease = { it.stopPlayback() },
                    modifier = Modifier
                        .fillMaxSize()
                        .align(Alignment.Center),
                )
            }
        }
        Row(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(14.dp)
                .yuyuGlass(shape = CircleShape, style = YuyuGlassStyle.Surface)
                .clickable(onClick = onSaveOrShare)
                .padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Download, size = 15.dp, tint = colors.ink)
            Text(text = YuyuStrings.t("Save"), style = YuyuType.tag.copy(fontWeight = FontWeight.Medium), color = colors.ink)
        }
    }
}

/** Banner displayed above source code when HTML/SVG web preview falls back due to size or render errors. */
@Composable
private fun FilePreviewFallbackBanner(
    reason: String,
    canRetry: Boolean,
    onRetry: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.warningTint)
            .padding(horizontal = 14.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.AlertCircle, size = 16.dp, tint = colors.warning)
        SelectionContainer(modifier = Modifier.weight(1f)) {
            Text(
                text = reason,
                style = YuyuType.facts,
                color = colors.ink,
            )
        }
        if (canRetry) {
            Text(
                text = YuyuStrings.t("Try again"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.control,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable(onClick = onRetry)
                    .padding(horizontal = 6.dp, vertical = 4.dp),
            )
        }
    }
    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
}

/** Decodes raw media bytes into UTF-8 SVG text when valid and containing an `<svg` root element. */
private fun decodeUtf8SvgOrNull(bytes: ByteArray): String? {
    if (bytes.isEmpty()) return null
    val decoded = runCatching {
        java.nio.charset.StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
            .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
            .decode(java.nio.ByteBuffer.wrap(bytes))
            .toString()
    }.getOrNull() ?: return null
    return decoded.takeIf { it.contains("<svg", ignoreCase = true) }
}

/**
 * Multi-language syntax-highlighted source code viewer with line numbers,
 * Git diff gutter marks (green bar + red deletion indicator), horizontal/vertical scroll, and initial-line jump.
 */
@Composable
private fun HighlightedCodeScroller(
    code: String,
    language: CodeLanguage?,
    codeChanges: CodeChanges,
    initialLine: Int?,
    targetKey: Any = Unit,
    bottomPadding: androidx.compose.ui.unit.Dp = 16.dp,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val listState = rememberLazyListState()
    val hScroll = rememberScrollState()

    val highlightedLines = remember(code, language, colors.isDark) {
        buildHighlightedLines(code, language, colors)
    }
    val gutterDigits = remember(highlightedLines.size) {
        highlightedLines.size.coerceAtLeast(1).toString().length.coerceAtLeast(3)
    }
    var scrolledToInitialLine by remember(targetKey, initialLine) { mutableStateOf(false) }

    LaunchedEffect(targetKey, initialLine, highlightedLines.size) {
        if (!scrolledToInitialLine && initialLine != null && initialLine in 1..highlightedLines.size) {
            scrolledToInitialLine = true
            listState.scrollToItem((initialLine - 4).coerceAtLeast(0))
        }
    }

    SelectionContainer {
        LazyColumn(
            state = listState,
            modifier = modifier
                .background(colors.codeBlock)
                .horizontalScroll(hScroll),
            contentPadding = PaddingValues(top = 10.dp, bottom = bottomPadding),
        ) {
            itemsIndexed(highlightedLines, key = { idx, _ -> idx }) { idx, lineText ->
                val lineNumber = idx + 1
                val isTarget = initialLine == lineNumber
                val isChanged = lineNumber in codeChanges.changed
                val hasRemovedBefore = lineNumber in codeChanges.removedBefore
                val rowBg = when {
                    isTarget -> colors.searchMark.copy(alpha = 0.28f)
                    isChanged -> colors.diffAdd.copy(alpha = 0.42f)
                    else -> Color.Transparent
                }
                Row(
                    modifier = Modifier
                        .background(rowBg)
                        .padding(end = 20.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // Git diff gutter marker
                    Box(modifier = Modifier.width(6.dp).height(20.dp)) {
                        if (isChanged) {
                            Box(
                                modifier = Modifier
                                    .width(3.dp)
                                    .height(20.dp)
                                    .background(colors.added),
                            )
                        } else if (hasRemovedBefore) {
                            Canvas(modifier = Modifier.size(6.dp).align(Alignment.TopStart)) {
                                val p = Path().apply {
                                    moveTo(0f, 0f)
                                    lineTo(size.width, size.height / 2f)
                                    lineTo(0f, size.height)
                                    close()
                                }
                                drawPath(p, colors.removed)
                            }
                        }
                    }
                    Text(
                        text = lineNumber.toString().padStart(gutterDigits, ' '),
                        style = YuyuType.code,
                        color = if (isTarget) colors.control else colors.faint,
                        textAlign = TextAlign.End,
                        modifier = Modifier.padding(start = 6.dp, end = 12.dp),
                    )
                    Text(
                        text = lineText,
                        style = YuyuType.code,
                        color = colors.ink,
                        softWrap = false,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

// ============================================================================
// Shared Syntax Highlighting & Git Status Badge Helpers (used by Files & Changes)
// ============================================================================

/** Splits highlighted source code into per-line `AnnotatedString`s preserving multi-line spans. */
internal fun buildHighlightedLines(
    code: String,
    language: CodeLanguage?,
    colors: YuyuColors,
): List<AnnotatedString> {
    val normalized = code.replace("\r\n", "\n").replace('\r', '\n')
    val spans = CodeHighlighter.highlight(normalized, language)
    val rawLines = TextLines.split(normalized)
    if (rawLines.isEmpty()) return listOf(AnnotatedString(""))

    val out = ArrayList<AnnotatedString>(rawLines.size)
    var lineStart = 0
    var spanIdx = 0
    for (line in rawLines) {
        val lineEnd = lineStart + line.length
        while (spanIdx < spans.size && spans[spanIdx].end <= lineStart) spanIdx++

        val annotated = buildAnnotatedString {
            append(line)
            var k = spanIdx
            while (k < spans.size && spans[k].start < lineEnd) {
                val sp = spans[k]
                val s = (sp.start - lineStart).coerceIn(0, line.length)
                val e = (sp.end - lineStart).coerceIn(0, line.length)
                if (e > s) {
                    addStyle(highlightSpanStyle(sp.type, colors), s, e)
                }
                if (sp.end > lineEnd) break
                k++
            }
        }
        out.add(annotated)
        lineStart = lineEnd + 1
    }
    return out
}

/** Highlights a complete code block into a single `AnnotatedString` (reused by Markdown code cards). */
internal fun highlightCodeBlock(
    code: String,
    language: CodeLanguage?,
    colors: YuyuColors,
): AnnotatedString {
    if (code.isEmpty() || language == null) return AnnotatedString(code)
    val spans: List<HighlightSpan> = CodeHighlighter.highlight(code, language)
    if (spans.isEmpty()) return AnnotatedString(code)
    return buildAnnotatedString {
        append(code)
        for (sp in spans) {
            val s = sp.start.coerceIn(0, code.length)
            val e = sp.end.coerceIn(0, code.length)
            if (e > s) addStyle(highlightSpanStyle(sp.type, colors), s, e)
        }
    }
}

/** Highlights a single line of code (used by DiffViewerScreen). */
internal fun highlightSingleLine(
    line: String,
    language: CodeLanguage?,
    colors: YuyuColors,
): AnnotatedString {
    if (line.isEmpty() || language == null) return AnnotatedString(line)
    val spans: List<HighlightSpan> = CodeHighlighter.highlight(line, language)
    return buildAnnotatedString {
        append(line)
        for (sp in spans) {
            val s = sp.start.coerceIn(0, line.length)
            val e = sp.end.coerceIn(0, line.length)
            if (e > s) addStyle(highlightSpanStyle(sp.type, colors), s, e)
        }
    }
}

private fun highlightSpanStyle(type: HighlightTokenType, colors: YuyuColors): SpanStyle {
    return when (type) {
        HighlightTokenType.KEYWORD -> SpanStyle(
            color = colors.syntaxKeyword,
            fontWeight = FontWeight.Medium,
        )
        HighlightTokenType.TYPE -> SpanStyle(
            color = colors.syntaxType,
        )
        HighlightTokenType.STRING -> SpanStyle(
            color = colors.syntaxString,
        )
        HighlightTokenType.NUMBER -> SpanStyle(
            color = colors.syntaxNumber,
        )
        HighlightTokenType.COMMENT -> SpanStyle(
            color = colors.syntaxComment,
            fontStyle = FontStyle.Italic,
        )
        HighlightTokenType.FUNCTION -> SpanStyle(
            color = colors.syntaxFunction,
        )
        HighlightTokenType.PROPERTY -> SpanStyle(
            color = colors.syntaxNumber,
        )
        HighlightTokenType.OPERATOR -> SpanStyle(
            color = colors.syntaxKeyword,
        )
        HighlightTokenType.PUNCTUATION -> SpanStyle(color = colors.ink2)
        HighlightTokenType.TAG -> SpanStyle(
            color = colors.added,
        )
        HighlightTokenType.ATTR -> SpanStyle(
            color = colors.syntaxFunction,
        )
    }
}

@Composable
internal fun GitStatusBadge(status: ChangeStatus) {
    val colors = Palette.colors
    val letter = when (status) {
        ChangeStatus.MODIFIED -> "M"
        ChangeStatus.ADDED -> "A"
        ChangeStatus.DELETED -> "D"
        ChangeStatus.RENAMED -> "R"
        ChangeStatus.COPIED -> "C"
        ChangeStatus.UNTRACKED -> "?"
        ChangeStatus.CONFLICTED -> "!"
        ChangeStatus.TYPECHANGE -> "T"
        ChangeStatus.OTHER -> "•"
    }
    val fg = gitStatusColor(status, colors)
    YuyuTag(
        text = letter,
        color = fg,
        background = fg.copy(alpha = 0.12f),
    )
}

internal fun gitStatusColor(status: ChangeStatus, colors: YuyuColors): Color = when (status) {
    ChangeStatus.MODIFIED, ChangeStatus.TYPECHANGE -> colors.warning
    ChangeStatus.ADDED, ChangeStatus.UNTRACKED -> colors.added
    ChangeStatus.DELETED, ChangeStatus.CONFLICTED -> colors.removed
    ChangeStatus.RENAMED, ChangeStatus.COPIED -> colors.violet
    ChangeStatus.OTHER -> colors.ink3
}

private data class DownloadedApkRecord(
    val file: File,
    val displayName: String,
    val mimeType: String,
    val sizeBytes: Long,
)

@Composable
private fun ApkFileActionPane(
    fileName: String,
    remoteSizeBytes: Long,
    isOnline: Boolean,
    downloading: Boolean,
    downloadProgress: Pair<Long, Long>?,
    downloadedApk: DownloadedApkRecord?,
    errorMessage: String?,
    onDownload: () -> Unit,
    onInstall: () -> Unit,
    onShare: () -> Unit,
) {
    val colors = Palette.colors
    val readyApk = downloadedApk?.takeIf { it.file.isFile }
    val sizeLabel = formatApkSize(readyApk?.sizeBytes ?: remoteSizeBytes)

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            modifier = Modifier
                .size(56.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Package, size = 28.dp, tint = colors.ink2)
        }

        SelectionContainer {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = fileName,
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = when {
                        readyApk != null && sizeLabel.isNotBlank() ->
                            YuyuStrings.tf("Downloaded · %@", sizeLabel)
                        readyApk != null ->
                            YuyuStrings.t("Downloaded")
                        sizeLabel.isNotBlank() ->
                            "${YuyuStrings.t("Android package (APK)")} · $sizeLabel"
                        else ->
                            YuyuStrings.t("Android package (APK)")
                    },
                    style = YuyuType.facts,
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                )
            }
        }

        if (downloading && downloadProgress != null) {
            val (received, total) = downloadProgress
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp),
            ) {
                if (total > 0L) {
                    val fraction = (received.toFloat() / total.toFloat()).coerceIn(0f, 1f)
                    LinearProgressIndicator(
                        progress = { fraction },
                        color = colors.control,
                        trackColor = colors.subtle,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(5.dp)
                            .clip(RoundedCornerShape(999.dp)),
                    )
                    Text(
                        text = "${formatApkSize(received)} / ${formatApkSize(total)}",
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                } else if (received > 0L) {
                    Text(
                        text = formatApkSize(received),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
            }
        }

        if (!errorMessage.isNullOrBlank()) {
            Row(
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.dangerTint)
                    .border(0.5.dp, colors.dangerBorder, RoundedCornerShape(12.dp))
                    .padding(12.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.AlertCircle, size = 16.dp, tint = colors.dangerStrong)
                SelectionContainer(modifier = Modifier.weight(1f)) {
                    Text(
                        text = errorMessage,
                        style = YuyuType.facts,
                        color = colors.dangerStrong,
                    )
                }
            }
        }

        if (readyApk != null) {
            Text(
                text = YuyuStrings.t("Ready to install or share"),
                style = YuyuType.tag,
                color = colors.ink3,
                textAlign = TextAlign.Center,
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                YuyuButton(
                    text = YuyuStrings.t("Install app"),
                    icon = YuyuIcon.Package,
                    compact = true,
                    enabled = !downloading,
                    onClick = onInstall,
                )
                YuyuButton(
                    text = YuyuStrings.t("Share"),
                    icon = YuyuIcon.Share,
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = !downloading,
                    onClick = onShare,
                )
            }
        } else {
            YuyuButton(
                text = if (downloading) YuyuStrings.t("Downloading…") else YuyuStrings.t("Download file"),
                icon = YuyuIcon.Download,
                compact = true,
                enabled = !downloading && isOnline,
                onClick = onDownload,
            )
            if (!isOnline) {
                Text(
                    text = YuyuStrings.t("Computer is offline"),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

private fun fileIconForPath(path: String): YuyuIcon {
    val lower = path.lowercase(Locale.ROOT)
    return when {
        FilePath.isImage(path) -> YuyuIcon.Image
        FilePath.isPlayable(path) -> YuyuIcon.Video
        lower.endsWith(".apk") -> YuyuIcon.Package
        lower.endsWith(".md") || lower.endsWith(".txt") -> YuyuIcon.Doc
        lower.endsWith(".pdf") -> YuyuIcon.Pdf
        lower.endsWith(".ts") || lower.endsWith(".tsx") -> YuyuIcon.Typescript
        CodeLanguage.fromPath(path) != null -> YuyuIcon.SourceCode
        else -> YuyuIcon.File
    }
}

private fun highlightPositions(path: String, positions: List<Int>, colors: YuyuColors): AnnotatedString {
    val posSet = positions.toHashSet()
    return buildAnnotatedString {
        var cpIdx = 0
        var i = 0
        while (i < path.length) {
            val cp = path.codePointAt(i)
            val count = Character.charCount(cp)
            val start = length
            append(path, i, i + count)
            if (cpIdx in posSet) {
                addStyle(SpanStyle(color = colors.control, fontWeight = FontWeight.SemiBold), start, length)
            }
            cpIdx++
            i += count
        }
    }
}

private fun formatByteSize(bytes: Int): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
    else -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
}
