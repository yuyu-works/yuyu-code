package com.anzhiyu.yuyucode.android.ui.projects

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuDialogTextField
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.newFolderNameProblem
import com.anzhiyu.yuyucode.android.ui.common.sheetProtectedBody
import com.anzhiyu.yuyucode.kit.client.completePath
import com.anzhiyu.yuyucode.kit.client.fsMkdir
import com.anzhiyu.yuyucode.kit.client.listDrives
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.HostFolderPath
import com.anzhiyu.yuyucode.kit.model.HostFolderPlatform
import com.anzhiyu.yuyucode.kit.model.HostFolderShortcut
import com.anzhiyu.yuyucode.kit.model.PathCompletion

/**
 * Remote host folder browser with **New folder** creation (`fs.mkdir`), quick shortcuts
 * (Home / Volumes / Root / Drives), breadcrumbs, manual path jump, show-hidden toggle,
 * and Git repo badges. Uses native 3x3 [DotMatrix] loaders everywhere.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProjectFolderBrowserSheet(
    host: HostModel,
    actionLabel: String = YuyuStrings.t("Open"),
    verbLabel: String = YuyuStrings.t("Opens"),
    note: String? = null,
    onDismiss: () -> Unit,
    onChoose: suspend (String) -> Unit,
) {
    val colors = Palette.colors
    var opening by remember(host.id) { mutableStateOf(false) }
    val sheetState = rememberModalBottomSheetState(
        skipPartiallyExpanded = true,
        confirmValueChange = { !opening },
    )

    ModalBottomSheet(
        onDismissRequest = { if (!opening) onDismiss() },
        sheetState = sheetState,
        containerColor = colors.app,
        dragHandle = null,
        contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        ProjectFolderBrowserContent(
            host = host,
            actionLabel = actionLabel,
            verbLabel = verbLabel,
            note = note,
            opening = opening,
            onOpeningChange = { opening = it },
            onDismiss = onDismiss,
            onChoose = onChoose,
        )
    }
}

@Composable
private fun ProjectFolderBrowserContent(
    host: HostModel,
    actionLabel: String,
    verbLabel: String,
    note: String?,
    opening: Boolean,
    onOpeningChange: (Boolean) -> Unit,
    onDismiss: () -> Unit,
    onChoose: suspend (String) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostState by host.state.collectAsState()
    var homePath by remember(host.id) { mutableStateOf<String?>(null) }
    val initialPlatform = remember(hostState.platform) {
        HostFolderPlatform.detect(system = hostState.platform)
    }
    val initialHomeListing = HostFolderPath.homeListing(initialPlatform)

    var currentDir by remember(host.id) { mutableStateOf(initialHomeListing) }
    val platform = remember(hostState.platform, homePath, currentDir) {
        HostFolderPlatform.detect(system = hostState.platform, samplePath = homePath ?: currentDir)
    }
    var drives by remember(host.id) { mutableStateOf<List<String>?>(null) }
    var supportsDrives by remember(host.id) { mutableStateOf<Boolean?>(null) }
    val effectiveSupportsDrives = platform == HostFolderPlatform.WINDOWS && (supportsDrives ?: true)

    var completion by remember(host.id) { mutableStateOf<PathCompletion?>(null) }
    var listedDrives by remember(host.id) { mutableStateOf<List<String>?>(null) }
    var loading by remember(host.id) { mutableStateOf(true) }
    var loadError by remember(host.id) { mutableStateOf<String?>(null) }
    var attempt by remember(host.id) { mutableIntStateOf(0) }
    var requestSeq by remember(host.id) { mutableIntStateOf(0) }

    var pickedPath by remember(currentDir) { mutableStateOf<String?>(null) }
    var showHidden by remember(host.id) { mutableStateOf(false) }
    var editingPath by remember(host.id) { mutableStateOf(false) }
    var typedPath by remember(host.id) { mutableStateOf("") }
    var actionError by remember(host.id) { mutableStateOf<String?>(null) }

    // New folder creation dialog state
    var newFolderOpen by remember(host.id) { mutableStateOf(false) }
    var newFolderName by remember(host.id) { mutableStateOf("") }
    var creatingFolder by remember(host.id) { mutableStateOf(false) }
    var newFolderError by remember(host.id) { mutableStateOf<String?>(null) }

    val atDrives = !editingPath && HostFolderPath.isDrivesSentinel(currentDir)

    LaunchedEffect(host.id, platform) {
        if (platform != HostFolderPlatform.WINDOWS) return@LaunchedEffect
        try {
            val roots = host.client.listDrives()
            drives = roots
            supportsDrives = roots.isNotEmpty()
        } catch (err: HostRpcException) {
            if (err.code == "unknown_method") supportsDrives = false
        } catch (_: Throwable) {
            // Keep default availability for manual retry.
        }
    }

    LaunchedEffect(host.id, currentDir, editingPath, typedPath, showHidden, attempt) {
        val seq = ++requestSeq
        loading = true
        loadError = null

        if (!editingPath && HostFolderPath.isDrivesSentinel(currentDir)) {
            val result = runCatching { host.client.listDrives() }
            if (seq != requestSeq) return@LaunchedEffect
            result
                .onSuccess { roots ->
                    drives = roots
                    listedDrives = roots
                    completion = null
                    supportsDrives = roots.isNotEmpty()
                    loadError = null
                }
                .onFailure { err ->
                    if ((err as? HostRpcException)?.code == "unknown_method") supportsDrives = false
                    loadError = err.message ?: YuyuStrings.t("Could not read this folder")
                }
            loading = false
            return@LaunchedEffect
        }

        val rawQuery = if (editingPath) {
            val trimmed = typedPath.trim()
            if (trimmed.isEmpty()) {
                loading = false
                return@LaunchedEffect
            }
            delay(260)
            trimmed
        } else {
            HostFolderPath.listing(currentDir, platform)
        }

        val sep = HostFolderPath.separator(rawQuery, platform)
        val needsHiddenFetch = showHidden && rawQuery.endsWith(sep)

        val result = runCatching {
            coroutineScope {
                val mainDeferred = async { host.client.completePath(rawQuery) }
                val hiddenDeferred = if (needsHiddenFetch) {
                    async { runCatching { host.client.completePath("$rawQuery.") }.getOrNull() }
                } else {
                    null
                }
                val mainRes = mainDeferred.await()
                val hiddenRes = hiddenDeferred?.await()
                mergeBrowserCompletions(mainRes, hiddenRes)
            }
        }

        if (seq != requestSeq) return@LaunchedEffect
        result
            .onSuccess { res ->
                if (!editingPath && currentDir.startsWith("~")) {
                    homePath = res.folder
                }
                completion = res
                listedDrives = null
                loadError = null
                if (editingPath) pickedPath = null
            }
            .onFailure { err ->
                loadError = err.message ?: YuyuStrings.t("Could not read this folder")
            }
        loading = false
    }

    val resolvedFolder = remember(completion, currentDir, atDrives) {
        when {
            atDrives -> HostFolderPath.DRIVES_SENTINEL
            completion != null -> completion!!.folder
            else -> currentDir
        }
    }
    val parentPath = remember(resolvedFolder, platform, effectiveSupportsDrives, atDrives) {
        if (atDrives) null else HostFolderPath.parent(resolvedFolder, platform, effectiveSupportsDrives)
    }
    val crumbs = remember(resolvedFolder, platform, effectiveSupportsDrives) {
        HostFolderPath.crumbs(resolvedFolder, platform, effectiveSupportsDrives)
    }
    val shortcuts = remember(platform, homePath, resolvedFolder, drives, effectiveSupportsDrives) {
        HostFolderPath.shortcuts(
            platform = platform,
            homePath = homePath,
            currentFolder = resolvedFolder,
            drives = drives,
            supportsDrives = effectiveSupportsDrives,
        )
    }

    val chosenTarget: String? = remember(pickedPath, editingPath, typedPath, completion, resolvedFolder, atDrives) {
        val comp = completion
        when {
            atDrives -> null
            pickedPath != null -> pickedPath
            editingPath -> {
                val exact = comp?.exact
                val typed = typedPath.trim()
                if (exact?.kind == "folder" && typed.isNotEmpty()) {
                    val base = comp.folder
                    if (typed.endsWith('/') || typed.endsWith('\\')) {
                        base
                    } else {
                        val leaf = typed.substringAfterLast('/').substringAfterLast('\\')
                        if (leaf.isEmpty() || leaf == "~") base else HostFolderPath.join(base, leaf)
                    }
                } else {
                    null
                }
            }
            !resolvedFolder.startsWith("~") -> resolvedFolder
            else -> comp?.folder
        }
    }
    val canCreateFolder = !atDrives && !editingPath && !resolvedFolder.startsWith("~") && !loading

    BackHandler(enabled = !opening && (editingPath || parentPath != null)) {
        if (editingPath) {
            editingPath = false
        } else if (parentPath != null) {
            currentDir = parentPath
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 420.dp, max = 660.dp)
            .imePadding()
            .navigationBarsPadding(),
    ) {
        // Header: Close | Host folder browser | New folder + Toggle path input
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val closeLabel = YuyuStrings.t("Close")
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .semantics {
                        contentDescription = closeLabel
                        role = Role.Button
                    }
                    .clip(CircleShape)
                    .background(colors.subtle)
                    .clickable(enabled = !opening, onClickLabel = closeLabel, role = Role.Button, onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Close, size = 14.dp, tint = colors.ink2)
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = hostState.name,
                    style = YuyuType.navTitle.copy(fontSize = 16.sp),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = if (atDrives) {
                        YuyuStrings.t("Drives")
                    } else {
                        ProjectRpcActions.shortDisplayPath(resolvedFolder)
                    },
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            // New folder button (`fs.mkdir`)
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(colors.subtle)
                    .clickable(enabled = canCreateFolder && !opening) {
                        newFolderName = ""
                        newFolderError = null
                        newFolderOpen = true
                    },
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.FolderAdd,
                    size = 15.dp,
                    tint = if (canCreateFolder) colors.control else colors.disabled,
                )
            }
            // Show hidden files toggle
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(if (showHidden) colors.controlTint else colors.subtle)
                    .clickable(enabled = !opening) { showHidden = !showHidden },
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = if (showHidden) YuyuIcon.Eye else YuyuIcon.EyeOff,
                    size = 15.dp,
                    tint = if (showHidden) colors.control else colors.ink2,
                )
            }
            // Path jump toggle
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(if (editingPath) colors.controlTint else colors.subtle)
                    .clickable(enabled = !opening) {
                        editingPath = !editingPath
                        if (editingPath) {
                            typedPath = if (atDrives) "" else resolvedFolder
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Search,
                    size = 15.dp,
                    tint = if (editingPath) colors.control else colors.ink2,
                )
            }
        }

        // Manual path entry bar
        if (editingPath) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .border(0.8.dp, colors.lineStrong, RoundedCornerShape(10.dp))
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.FolderSearch, size = 15.dp, tint = colors.ink3)
                Box(modifier = Modifier.weight(1f)) {
                    if (typedPath.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("Enter a folder path…"),
                            style = YuyuType.facts,
                            color = colors.faint,
                        )
                    }
                    BasicTextField(
                        value = typedPath,
                        onValueChange = { typedPath = it },
                        singleLine = true,
                        textStyle = YuyuType.code.copy(color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (typedPath.isNotEmpty()) {
                    YuyuIconView(
                        icon = YuyuIcon.Close,
                        size = 13.dp,
                        tint = colors.ink3,
                        modifier = Modifier.clickable { typedPath = "" },
                    )
                }
            }
        } else {
            // Quick-access shortcut chips (Home / Volumes / Root / Drives)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 14.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                shortcuts.forEach { sc ->
                    val label = when (val k = sc.kind) {
                        HostFolderShortcut.Kind.Home -> YuyuStrings.t("Home")
                        HostFolderShortcut.Kind.Volumes -> YuyuStrings.t("Volumes")
                        HostFolderShortcut.Kind.Root -> "/"
                        HostFolderShortcut.Kind.Drives -> YuyuStrings.t("Drives")
                        is HostFolderShortcut.Kind.Drive -> k.label
                    }
                    val active = HostFolderPath.normalizedForComparison(resolvedFolder, platform) ==
                        HostFolderPath.normalizedForComparison(sc.path, platform)
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (active) colors.controlTint else colors.subtle)
                            .clickable {
                                pickedPath = null
                                currentDir = sc.path
                            }
                            .padding(horizontal = 10.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        YuyuIconView(
                            icon = when (sc.kind) {
                                HostFolderShortcut.Kind.Home -> YuyuIcon.Home
                                HostFolderShortcut.Kind.Volumes,
                                HostFolderShortcut.Kind.Drives,
                                is HostFolderShortcut.Kind.Drive,
                                -> YuyuIcon.HardDrive
                                HostFolderShortcut.Kind.Root -> YuyuIcon.Folder
                            },
                            size = 12.dp,
                            tint = if (active) colors.control else colors.ink3,
                        )
                        Text(
                            text = label,
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                            color = if (active) colors.control else colors.ink2,
                        )
                    }
                }
            }

            // Breadcrumbs trail
            if (crumbs.isNotEmpty()) {
                val crumbScroll = rememberScrollState()
                LaunchedEffect(crumbs.size) {
                    crumbScroll.scrollTo(crumbScroll.maxValue)
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(crumbScroll)
                        .padding(horizontal = 14.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    crumbs.forEachIndexed { idx, crumb ->
                        if (idx > 0) {
                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 11.dp, tint = colors.faint)
                        }
                        val isLast = idx == crumbs.lastIndex
                        Text(
                            text = if (crumb.isDrivesPlace) YuyuStrings.t("Drives") else crumb.name,
                            style = YuyuType.tag.copy(
                                fontWeight = if (isLast) FontWeight.SemiBold else FontWeight.Normal,
                            ),
                            color = if (isLast) colors.ink else colors.ink3,
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .clickable(enabled = !isLast) {
                                    pickedPath = null
                                    currentDir = crumb.path
                                }
                                .padding(horizontal = 5.dp, vertical = 3.dp),
                        )
                    }
                }
            }
        }

        HorizontalDivider(thickness = 0.5.dp, color = colors.line)

        if (!actionError.isNullOrBlank()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 8.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.dangerTint)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.AlertCircle, size = 15.dp, tint = colors.dangerStrong)
                SelectionContainer(modifier = Modifier.weight(1f)) {
                    Text(text = actionError!!, style = YuyuType.facts, color = colors.dangerStrong)
                }
            }
        }

        // Folder list body
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .sheetProtectedBody(),
        ) {
            when {
                loading -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(160.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        DotMatrix(size = 18.dp, color = colors.ink3, animated = true)
                    }
                }
                loadError != null -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.AlertCircle, size = 24.dp, tint = colors.dangerStrong)
                        Text(text = loadError!!, style = YuyuType.facts, color = colors.ink2)
                        YuyuButton(
                            text = YuyuStrings.t("Retry"),
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            onClick = { attempt++ },
                        )
                    }
                }
                atDrives -> {
                    LazyColumn(modifier = Modifier.fillMaxSize()) {
                        items(LazyListKeyUtils.deduplicateByKey(listedDrives.orEmpty()) { it }, key = { "drive:$it" }) { drive ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        pickedPath = null
                                        currentDir = drive
                                    }
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.HardDrive, size = 18.dp, tint = colors.ink2)
                                Text(
                                    text = drive,
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                            }
                            HorizontalDivider(
                                thickness = 0.5.dp,
                                color = colors.lineSubtle,
                                modifier = Modifier.padding(start = 46.dp),
                            )
                        }
                    }
                }
                else -> {
                    val entries = completion?.entries.orEmpty()
                    LazyColumn(modifier = Modifier.fillMaxSize()) {
                        if (!editingPath && parentPath != null) {
                            item(key = "__parent") {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            pickedPath = null
                                            currentDir = parentPath
                                        }
                                        .padding(horizontal = 16.dp, vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.ArrowLeft, size = 16.dp, tint = colors.ink3)
                                    Text(
                                        text = "..",
                                        style = YuyuType.rowTitle,
                                        color = colors.ink2,
                                    )
                                }
                                HorizontalDivider(
                                    thickness = 0.5.dp,
                                    color = colors.lineSubtle,
                                    modifier = Modifier.padding(start = 46.dp),
                                )
                            }
                        }

                        if (entries.isEmpty()) {
                            item(key = "__empty") {
                                Text(
                                    text = YuyuStrings.t("No subfolders here"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 22.dp),
                                )
                            }
                        } else {
                            items(LazyListKeyUtils.deduplicateByKey(entries) { it.name }, key = { "entry:${it.name}" }) { entry ->
                                val baseFolder = completion?.folder ?: resolvedFolder
                                val entryPath = HostFolderPath.join(baseFolder, entry.name)
                                val isRepo = entry.repo == true
                                val isPicked = pickedPath == entryPath
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(if (isPicked) colors.controlTint else colors.app)
                                        .clickable {
                                            if (isPicked) {
                                                pickedPath = null
                                                editingPath = false
                                                currentDir = entryPath
                                            } else {
                                                pickedPath = entryPath
                                            }
                                        }
                                        .padding(horizontal = 16.dp, vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    YuyuIconView(
                                        icon = if (isRepo) YuyuIcon.FolderLibrary else YuyuIcon.Folder,
                                        size = 18.dp,
                                        tint = if (isRepo) colors.control else colors.folder,
                                    )
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = entry.name,
                                            style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        if (isRepo) {
                                            Text(
                                                text = YuyuStrings.t("Git repository"),
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                            )
                                        }
                                    }
                                    Box(
                                        modifier = Modifier
                                            .size(32.dp)
                                            .clip(CircleShape)
                                            .clickable {
                                                pickedPath = null
                                                editingPath = false
                                                currentDir = entryPath
                                            },
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                                    }
                                }
                                HorizontalDivider(
                                    thickness = 0.5.dp,
                                    color = colors.lineSubtle,
                                    modifier = Modifier.padding(start = 46.dp),
                                )
                            }
                        }
                    }
                }
            }
        }

        // Bottom confirmation footer
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.desk)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (!note.isNullOrBlank()) {
                Text(
                    text = note,
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
            val targetName = chosenTarget?.let { ProjectRpcActions.folderName(it) }
            val buttonLabel = when {
                targetName != null -> "$actionLabel \"$targetName\""
                else -> actionLabel
            }
            YuyuButton(
                text = if (opening) "$verbLabel…" else buttonLabel,
                style = YuyuButtonStyle.Primary,
                enabled = chosenTarget != null && !opening,
                loading = opening,
                onClick = {
                    val path = chosenTarget ?: return@YuyuButton
                    actionError = null
                    onOpeningChange(true)
                    scope.launch {
                        runCatching { onChoose(path) }
                            .onSuccess {
                                onOpeningChange(false)
                                onDismiss()
                            }
                            .onFailure { err ->
                                onOpeningChange(false)
                                actionError = err.message ?: YuyuStrings.t("Could not open this folder")
                            }
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }

    // New folder creation dialog (`fs.mkdir`)
    if (newFolderOpen) {
        val nameProblem = newFolderNameProblem(newFolderName, platform)
        AlertDialog(
            onDismissRequest = { if (!creatingFolder) newFolderOpen = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.t("New folder"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = ProjectRpcActions.shortDisplayPath(resolvedFolder),
                        style = YuyuType.code.copy(fontSize = 12.sp),
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    YuyuDialogTextField(
                        value = newFolderName,
                        onValueChange = {
                            newFolderName = it
                            newFolderError = null
                        },
                        placeholder = YuyuStrings.t("Folder name"),
                        singleLine = true,
                    )
                    (nameProblem ?: newFolderError)?.takeIf { it.isNotBlank() }?.let { problem ->
                        Text(
                            text = problem,
                            style = YuyuType.facts,
                            color = colors.dangerStrong,
                        )
                    }
                }
            },
            dismissButton = {
                TextButton(enabled = !creatingFolder, onClick = { newFolderOpen = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                val trimmed = newFolderName.trim()
                val valid = HostFolderPath.isValidNewFolderName(trimmed) && nameProblem == null
                TextButton(
                    enabled = valid && !creatingFolder,
                    onClick = {
                        creatingFolder = true
                        newFolderError = null
                        val targetPath = HostFolderPath.join(resolvedFolder, trimmed)
                        scope.launch {
                            runCatching { host.client.fsMkdir(targetPath, resolvedFolder) }
                                .onSuccess {
                                    creatingFolder = false
                                    newFolderOpen = false
                                    pickedPath = null
                                    currentDir = targetPath
                                    attempt++
                                }
                                .onFailure { err ->
                                    creatingFolder = false
                                    newFolderError = err.message ?: YuyuStrings.t("Couldn't create folder")
                                }
                        }
                    },
                ) {
                    if (creatingFolder) {
                        DotMatrix(size = 13.dp, color = colors.control, animated = true)
                    } else {
                        Text(YuyuStrings.t("Create"), color = if (valid) colors.control else colors.disabled)
                    }
                }
            },
        )
    }
}

private fun mergeBrowserCompletions(main: PathCompletion, hidden: PathCompletion?): PathCompletion {
    if (hidden == null || hidden.entries.isEmpty()) return main
    val seen = LinkedHashMap<String, PathCompletion.Entry>(main.entries.size + hidden.entries.size)
    for (entry in main.entries) seen[entry.name] = entry
    for (entry in hidden.entries) seen.putIfAbsent(entry.name, entry)
    return main.copy(entries = seen.values.sortedBy { it.name.lowercase() })
}
