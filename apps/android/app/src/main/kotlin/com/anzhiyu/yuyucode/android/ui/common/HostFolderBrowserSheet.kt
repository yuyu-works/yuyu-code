package com.anzhiyu.yuyucode.android.ui.common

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
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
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
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.kit.client.completePath
import com.anzhiyu.yuyucode.kit.client.listDrives
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.HostFolderPath
import com.anzhiyu.yuyucode.kit.model.HostFolderPlatform
import com.anzhiyu.yuyucode.kit.model.HostFolderShortcut
import com.anzhiyu.yuyucode.kit.model.PathCompletion

// ============================================================================
// 电脑文件夹浏览器（1:1 复刻 iOS HostFolderBrowser.swift）
// 通过主机 `paths.complete` 实时逐级浏览任意目录，支持 Git 仓库标识、手动路径直达、
// 显示隐藏目录、返回上一级与一键打开/添加为项目。
// ============================================================================

/**
 * Minimum height (in dp) for [HostFolderBrowserSheet]'s folder list container:
 * keeps the pre-#702 `240dp` floor while the keyboard is closed so stepping between short and long
 * directories does not jump sharply under the finger, and relaxes to `120dp` while the soft
 * keyboard is open so the path field, list, and action button remain visible.
 */
internal fun hostFolderListMinHeightDp(imeVisible: Boolean): Float =
    if (imeVisible) 120f else 240f

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HostFolderBrowserSheet(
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
        // 底部安全距与软键盘抬升由内部 bottomSafeWithImePadding 统一管理，避免双重留白
        contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        HostFolderBrowserContent(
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
private fun HostFolderBrowserContent(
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
    val isWindows = platform == HostFolderPlatform.WINDOWS
    val homeListing = HostFolderPath.homeListing(platform)

    var drives by remember(host.id) { mutableStateOf<List<String>?>(null) }
    var supportsDrives by remember(host.id) { mutableStateOf<Boolean?>(null) }
    val effectiveSupportsDrives = platform == HostFolderPlatform.WINDOWS && (supportsDrives ?: true)

    var completion by remember(host.id) { mutableStateOf<PathCompletion?>(null) }
    var listedDrives by remember(host.id) { mutableStateOf<List<String>?>(null) }
    var lastQueriedRaw by remember(host.id) { mutableStateOf("") }
    var loading by remember(host.id) { mutableStateOf(true) }
    var loadError by remember(host.id) { mutableStateOf<String?>(null) }
    var attempt by remember(host.id) { mutableIntStateOf(0) }
    var requestSeq by remember(host.id) { mutableIntStateOf(0) }

    // Selected child folder not yet entered (null means bottom button opens currentDir)
    var pickedPath by remember(currentDir) { mutableStateOf<String?>(null) }
    var showHidden by remember(host.id) { mutableStateOf(false) }

    // Optional manual path jump / filter bar
    var editingPath by remember(host.id) { mutableStateOf(false) }
    var typedPath by remember(host.id) { mutableStateOf("") }
    var actionError by remember(host.id) { mutableStateOf<String?>(null) }

    val atDrives = !editingPath && HostFolderPath.isDrivesSentinel(currentDir)

    // Probe `paths.drives` on Windows hosts; gracefully hide Drives UI on older hosts returning unknown_method
    LaunchedEffect(host.id, platform) {
        if (platform != HostFolderPlatform.WINDOWS) return@LaunchedEffect
        try {
            val roots = host.client.listDrives()
            drives = roots
            supportsDrives = roots.isNotEmpty()
        } catch (err: HostRpcException) {
            if (err.code == "unknown_method") {
                supportsDrives = false
            }
        } catch (_: Throwable) {
            // Keep default availability so the user can retry from the Drives view.
        }
    }

    // Unified directory/drives listing flow with monotonic requestSeq to drop out-of-order responses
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
                    if ((err as? HostRpcException)?.code == "unknown_method") {
                        supportsDrives = false
                    }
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
            delay(280)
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
                mergePathCompletions(mainRes, hiddenRes)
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
                lastQueriedRaw = rawQuery
                loadError = null
                if (editingPath) pickedPath = null
            }
            .onFailure { err ->
                loadError = err.message ?: YuyuStrings.t("Could not read this folder")
            }
        loading = false
    }

    val isUnreadable = remember(completion, atDrives) {
        !atDrives && completion != null && HostFolderPath.isUnreadable(completion!!)
    }

    val exactFolderPath = remember(completion, lastQueriedRaw, editingPath, platform) {
        val comp = completion ?: return@remember null
        if (!editingPath) return@remember null
        val exact = comp.exact?.takeIf { it.kind == "folder" } ?: return@remember null
        val querySep = HostFolderPath.separator(lastQueriedRaw, platform)
        if (lastQueriedRaw.endsWith(querySep)) return@remember null
        val tailSegment = lastQueriedRaw.substringAfterLast(querySep)
        if (tailSegment.isEmpty() || tailSegment == "~" || tailSegment == "." || tailSegment == "..") {
            return@remember null
        }
        HostFolderPath.join(comp.folder, tailSegment)
    }
    val shownDir = if (atDrives) HostFolderPath.DRIVES_SENTINEL else (exactFolderPath ?: completion?.folder ?: currentDir)
    val sep = HostFolderPath.separator(shownDir, platform)
    val parentDir = remember(shownDir, platform, effectiveSupportsDrives) {
        HostFolderPath.parent(shownDir, platform, supportsDrives = effectiveSupportsDrives)
    }
    val targetPath = if (atDrives || isUnreadable) null else (pickedPath ?: exactFolderPath ?: completion?.folder)
    val shortcuts = remember(platform, homePath, shownDir, drives, effectiveSupportsDrives) {
        HostFolderPath.shortcuts(
            platform = platform,
            homePath = homePath,
            currentFolder = shownDir,
            drives = drives,
            supportsDrives = effectiveSupportsDrives,
        )
    }
    val crumbs = remember(shownDir, platform, effectiveSupportsDrives) {
        HostFolderPath.crumbs(shownDir, platform, supportsDrives = effectiveSupportsDrives)
    }

    fun jumpTo(destination: String) {
        editingPath = false
        pickedPath = null
        actionError = null
        currentDir = destination
    }

    BackHandler(enabled = !opening && (editingPath || parentDir != null)) {
        if (editingPath) {
            editingPath = false
        } else if (parentDir != null) {
            jumpTo(parentDir)
        }
    }

    val folderItems = remember(completion, showHidden) {
        val comp = completion ?: return@remember emptyList()
        comp.entries
            .filter { entry ->
                entry.kind == "folder" && (showHidden || !entry.name.startsWith("."))
            }
            .sortedBy { it.name.lowercase() }
            .map { entry ->
                BrowserFolderEntry(
                    name = entry.name,
                    path = HostFolderPath.join(comp.folder, entry.name),
                    repo = entry.repo == true,
                )
            }
    }

    val langVersion = LocalLanguageVersion.current
    val headerTitle = remember(shownDir, homePath, platform, atDrives, langVersion) {
        if (atDrives) return@remember YuyuStrings.t("This PC")
        val normalized = HostFolderPath.normalizedForComparison(shownDir, platform)
        if (homePath != null && normalized == HostFolderPath.normalizedForComparison(homePath!!, platform)) {
            return@remember YuyuStrings.t("Home folder")
        }
        if (shownDir.startsWith("~")) return@remember YuyuStrings.t("Home folder")
        val rootPath = HostFolderPath.root(shownDir, platform)
        if (normalized == HostFolderPath.normalizedForComparison(rootPath, platform)) {
            return@remember rootPath
        }
        val trimmed = if (shownDir.length > 1 && shownDir.endsWith(sep)) shownDir.dropLast(1) else shownDir
        trimmed.substringAfterLast(sep).ifEmpty { trimmed }
    }
    val shortShownPath = remember(shownDir, homePath, atDrives, hostState.name) {
        if (atDrives) hostState.name else shortenWithHome(shownDir, homePath)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .bottomSafeWithImePadding(minBottomWhenNoNavBar = 14.dp),
    ) {
        // 顶部标题栏：关闭 + 目录名/路径 + 返回上一级 / 手动路径切换
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val closeLabel = YuyuStrings.t("Close")
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .semantics {
                        contentDescription = closeLabel
                        role = Role.Button
                    }
                    .clip(CircleShape)
                    .background(colors.card)
                    .border(0.5.dp, colors.line, CircleShape)
                    .clickable(enabled = !opening, onClickLabel = closeLabel, role = Role.Button, onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Close, size = 15.dp, tint = colors.ink)
            }

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = headerTitle,
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = shortShownPath,
                    style = YuyuType.code.copy(fontSize = 11.5.sp),
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            // 切换手动路径输入框：预填带尾随分隔符的目录路径，防止防抖后被主机按末斜杠切回父目录
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(if (editingPath) colors.primaryBg else colors.card)
                    .border(0.5.dp, if (editingPath) colors.control else colors.line, CircleShape)
                    .clickable(enabled = !opening) {
                        editingPath = !editingPath
                        if (editingPath) {
                            typedPath = if (shownDir.endsWith(sep)) shownDir else "$shownDir$sep"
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

            // 返回上一级目录按钮
            if (parentDir != null) {
                Row(
                    modifier = Modifier
                        .height(34.dp)
                        .clip(CircleShape)
                        .background(colors.card)
                        .border(0.5.dp, colors.line, CircleShape)
                        .clickable(enabled = !opening) {
                            editingPath = false
                            currentDir = parentDir
                        }
                        .padding(horizontal = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.ArrowUp, size = 14.dp, tint = colors.ink)
                    Text(
                        text = YuyuStrings.t("Up one folder"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                }
            }
        }

        // 可选路径输入直达栏
        if (editingPath) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 10.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.card)
                    .border(0.5.dp, colors.control, RoundedCornerShape(12.dp))
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // 主目录快捷跳转胶囊
                Text(
                    text = "~",
                    style = YuyuType.code.copy(fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(colors.primaryBg)
                        .clickable { typedPath = homeListing }
                        .padding(horizontal = 7.dp, vertical = 2.dp),
                )
                Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (typedPath.isEmpty()) {
                        Text(
                            text = if (isWindows) "C:\\Projects\\" else "~/Projects/",
                            style = YuyuType.code.copy(fontSize = 13.sp),
                            color = colors.faint,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    BasicTextField(
                        value = typedPath,
                        onValueChange = { typedPath = it },
                        singleLine = true,
                        textStyle = YuyuType.code.copy(fontSize = 13.sp, color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (typedPath.isNotEmpty()) {
                    YuyuIconView(
                        icon = YuyuIcon.Close,
                        size = 14.dp,
                        tint = colors.faint,
                        modifier = Modifier.clickable { typedPath = "" },
                    )
                }
            }
        }

        // 提示语 + 目录数量头 + 隐藏文件夹切换 + 已有缓存时的独立错误提示条
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (!note.isNullOrBlank()) {
                Text(
                    text = note,
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            if (loadError != null && completion != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.dangerTint)
                        .border(0.5.dp, colors.dangerBorder, RoundedCornerShape(10.dp))
                        .padding(horizontal = 10.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Alert, size = 14.dp, tint = colors.dangerStrong)
                    SelectionContainer(modifier = Modifier.weight(1f)) {
                        Text(
                            text = loadError!!,
                            style = YuyuType.tag,
                            color = colors.dangerStrong,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Text(
                        text = YuyuStrings.t("Try again"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.dangerStrong,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { attempt++ }
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
            // Quick-access location shortcuts (Home, Volumes / This PC / Drives, Root)
            if (shortcuts.isNotEmpty()) {
                val shortcutsScroll = rememberScrollState()
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(shortcutsScroll)
                        .padding(bottom = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    shortcuts.forEach { shortcut ->
                        val active = (shortcut.kind == HostFolderShortcut.Kind.Home && shownDir.startsWith("~")) ||
                            HostFolderPath.normalizedForComparison(shownDir, platform) ==
                            HostFolderPath.normalizedForComparison(shortcut.path, platform)
                        val icon = when (shortcut.kind) {
                            HostFolderShortcut.Kind.Home -> YuyuIcon.Home
                            HostFolderShortcut.Kind.Volumes,
                            HostFolderShortcut.Kind.Drives,
                            is HostFolderShortcut.Kind.Drive,
                            -> YuyuIcon.HardDrive
                            HostFolderShortcut.Kind.Root -> YuyuIcon.Computer
                        }
                        val label = when (val kind = shortcut.kind) {
                            HostFolderShortcut.Kind.Home -> YuyuStrings.t("Home folder")
                            HostFolderShortcut.Kind.Volumes -> YuyuStrings.t("Volumes")
                            HostFolderShortcut.Kind.Root -> YuyuStrings.t("Root")
                            HostFolderShortcut.Kind.Drives -> YuyuStrings.t("This PC")
                            is HostFolderShortcut.Kind.Drive -> kind.label
                        }
                        Row(
                            modifier = Modifier
                                .height(32.dp)
                                .clip(CircleShape)
                                .background(if (active) colors.card else colors.subtle)
                                .border(
                                    0.5.dp,
                                    if (active) colors.control.copy(alpha = 0.45f) else colors.lineSubtle,
                                    CircleShape,
                                )
                                .clickable(enabled = !opening && !active) { jumpTo(shortcut.path) }
                                .padding(horizontal = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            YuyuIconView(
                                icon = icon,
                                size = 14.dp,
                                tint = if (active) colors.control else colors.iconInk,
                            )
                            Text(
                                text = label,
                                style = YuyuType.tag.copy(
                                    fontSize = 13.sp,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                ),
                                color = if (active) colors.ink else colors.ink2,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }

            // Scrollable path breadcrumbs
            if (!shownDir.startsWith("~") && crumbs.isNotEmpty()) {
                val crumbsScroll = rememberScrollState()
                LaunchedEffect(shownDir) {
                    crumbsScroll.scrollTo(crumbsScroll.maxValue)
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(crumbsScroll),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    crumbs.forEachIndexed { idx, crumb ->
                        val isLast = idx == crumbs.lastIndex
                        val crumbLabel = if (crumb.isDrivesPlace) YuyuStrings.t("This PC") else crumb.name
                        Text(
                            text = crumbLabel,
                            style = if (crumb.isDrivesPlace) {
                                YuyuType.tag.copy(
                                    fontSize = 12.5.sp,
                                    fontWeight = if (isLast) FontWeight.SemiBold else FontWeight.Normal,
                                )
                            } else {
                                YuyuType.code.copy(
                                    fontSize = 12.sp,
                                    fontWeight = if (isLast) FontWeight.SemiBold else FontWeight.Normal,
                                )
                            },
                            color = if (isLast) colors.ink else colors.ink3,
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .then(
                                    if (!isLast) Modifier.clickable(enabled = !opening) { jumpTo(crumb.path) } else Modifier,
                                )
                                .padding(horizontal = 5.dp, vertical = 3.dp),
                        )
                        if (!isLast) {
                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 11.dp, tint = colors.faint)
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val itemCount = when {
                    atDrives -> listedDrives?.size
                    completion != null && !isUnreadable -> folderItems.size
                    else -> null
                }
                Text(
                    text = buildString {
                        append(if (atDrives) YuyuStrings.t("Drives") else YuyuStrings.t("Folders"))
                        if (itemCount != null) append("  $itemCount")
                    },
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink3,
                    modifier = Modifier.weight(1f),
                )
                if (!atDrives) {
                    Text(
                        text = if (showHidden) {
                            if (YuyuStrings.isChinese()) "隐藏 . 目录" else "Hide hidden"
                        } else {
                            if (YuyuStrings.isChinese()) "显示 . 目录" else "Show hidden"
                        },
                        style = YuyuType.tag,
                        color = colors.control,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { showHidden = !showHidden }
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
        }

        Spacer(Modifier.height(6.dp))

        val imeVisible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
        val minListHeight = hostFolderListMinHeightDp(imeVisible).dp

        // 中部文件夹列表（对齐 iOS HostFolderPage）
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .heightIn(min = minListHeight, max = 380.dp)
                .padding(horizontal = 16.dp)
                .clip(RoundedCornerShape(15.dp))
                .background(colors.subtle)
                .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(15.dp))
                .sheetProtectedBody(),
        ) {
            when {
                loading && completion == null && listedDrives == null -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(minListHeight),
                        contentAlignment = Alignment.Center,
                    ) {
                        DotMatrix(size = 18.dp, color = colors.ink3, animated = true)
                    }
                }
                loadError != null && completion == null && listedDrives == null -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SelectionContainer {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = loadError!!,
                                    style = YuyuType.facts,
                                    color = colors.dangerStrong,
                                )
                                Text(
                                    text = YuyuStrings.t("You can go up, or try again."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Try again"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { attempt++ },
                            )
                            if (parentDir != null) {
                                YuyuButton(
                                    text = YuyuStrings.t("Go up"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = { jumpTo(parentDir) },
                                )
                            }
                        }
                    }
                }
                atDrives -> {
                    val roots = listedDrives.orEmpty()
                    if (roots.isEmpty()) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 32.dp, horizontal = 16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = YuyuStrings.t("No drives found."),
                                style = YuyuType.body,
                                color = colors.ink2,
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Try again"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { attempt++ },
                            )
                        }
                    } else {
                        LazyColumn(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(4.dp),
                        ) {
                            items(roots, key = { it }) { drive ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(46.dp)
                                        .clip(RoundedCornerShape(11.dp))
                                        .clickable(enabled = !opening) { jumpTo(drive) }
                                        .padding(horizontal = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.HardDrive, size = 18.dp, tint = colors.iconInk)
                                    Text(
                                        text = drive,
                                        style = YuyuType.code.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                                }
                            }
                        }
                    }
                }
                isUnreadable -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = YuyuStrings.tf("This folder can't be read on %@.", hostState.name),
                            style = YuyuType.body,
                            color = colors.ink,
                        )
                        Text(
                            text = YuyuStrings.t("Check permissions on your computer, or go up to choose another folder."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Try again"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { attempt++ },
                            )
                            if (parentDir != null) {
                                YuyuButton(
                                    text = YuyuStrings.t("Go up"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = { jumpTo(parentDir) },
                                )
                            }
                        }
                    }
                }
                folderItems.isEmpty() -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 32.dp, horizontal = 16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("No folders here."),
                            style = YuyuType.body,
                            color = colors.ink2,
                        )
                        Text(
                            text = if (HostFolderPath.isMountedVolumePath(shownDir, platform)) {
                                YuyuStrings.tf("You can still open this folder, or check disk permissions on %@.", hostState.name)
                            } else {
                                YuyuStrings.t("You can still open this folder.")
                            },
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(4.dp),
                    ) {
                        items(folderItems, key = { it.path }) { item ->
                            val selected = item.path == pickedPath
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(46.dp)
                                    .clip(RoundedCornerShape(11.dp))
                                    .background(if (selected) colors.card else Color.Transparent)
                                    .then(
                                        if (selected) Modifier.border(0.5.dp, colors.line, RoundedCornerShape(11.dp))
                                        else Modifier,
                                    ),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                // 左侧主点击区：单击选中该目录；再次单击已选中项则直接进入
                                Row(
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(46.dp)
                                        .clickable(enabled = !opening) {
                                            if (selected) {
                                                editingPath = false
                                                currentDir = item.path
                                            } else {
                                                pickedPath = item.path
                                            }
                                        }
                                        .padding(start = 12.dp, end = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    YuyuIconView(
                                        icon = if (item.repo) YuyuIcon.FolderOpen else YuyuIcon.Folder,
                                        size = 18.dp,
                                        tint = if (item.repo) colors.control else colors.folder,
                                    )
                                    Text(
                                        text = item.name,
                                        style = YuyuType.body.copy(
                                            fontSize = 15.sp,
                                            fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal,
                                        ),
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (item.repo) {
                                        Text(
                                            text = YuyuStrings.t("Git repository"),
                                            style = YuyuType.tag,
                                            color = colors.ink3,
                                            maxLines = 1,
                                        )
                                    }
                                }

                                // 右侧箭头独立热区：一键进入该子目录
                                Box(
                                    modifier = Modifier
                                        .size(width = 40.dp, height = 46.dp)
                                        .clickable(enabled = !opening) {
                                            editingPath = false
                                            currentDir = item.path
                                        },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    YuyuIconView(
                                        icon = YuyuIcon.ChevronRight,
                                        size = 14.dp,
                                        tint = colors.faint,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(10.dp))
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

        // 底部操作区：待打开路径预览芯片 + 全宽主按钮
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.card)
                .padding(horizontal = 18.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (!actionError.isNullOrBlank()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Alert, size = 14.dp, tint = colors.dangerStrong)
                    SelectionContainer(modifier = Modifier.weight(1f)) {
                        Text(
                            text = actionError!!,
                            style = YuyuType.tag,
                            color = colors.dangerStrong,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            } else if (atDrives) {
                Text(
                    text = YuyuStrings.t("Choose a drive to browse."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            } else {
                val previewPath = shortenWithHome(targetPath ?: shownDir, homePath)
                val previewSep = folderSeparatorOf(previewPath)
                val lastSepIdx = previewPath.dropLast(1).lastIndexOf(previewSep)
                val head = if (lastSepIdx >= 0) previewPath.substring(0, lastSepIdx + 1) else ""
                val tail = if (lastSepIdx >= 0) previewPath.substring(lastSepIdx + 1) else previewPath
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = verbLabel,
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                    Row(
                        modifier = Modifier
                            .weight(1f, fill = false)
                            .clip(RoundedCornerShape(8.dp))
                            .background(colors.subtle)
                            .padding(horizontal = 9.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Folder, size = 13.dp, tint = colors.folder)
                        Text(
                            text = buildAnnotatedString {
                                if (head.isNotEmpty()) {
                                    withStyle(SpanStyle(color = colors.ink3)) { append(head) }
                                }
                                withStyle(SpanStyle(color = colors.ink, fontWeight = FontWeight.Medium)) { append(tail) }
                            },
                            style = YuyuType.code.copy(fontSize = 12.5.sp),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            YuyuButton(
                text = if (opening) YuyuStrings.t("Opening…") else actionLabel,
                enabled = !opening && !atDrives && !isUnreadable && loadError == null && targetPath != null && completion != null,
                onClick = {
                    val chosen = targetPath ?: return@YuyuButton
                    onOpeningChange(true)
                    actionError = null
                    scope.launch {
                        runCatching { onChoose(chosen) }
                            .onSuccess {
                                onOpeningChange(false)
                                onDismiss()
                            }
                            .onFailure { err ->
                                actionError = err.message ?: YuyuStrings.t("Could not open this folder")
                                onOpeningChange(false)
                            }
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

private data class BrowserFolderEntry(
    val name: String,
    val path: String,
    val repo: Boolean,
)

/** Says why the computer cannot make a folder called [name], which older computers do not explain. */
internal fun newFolderNameProblem(name: String, platform: HostFolderPlatform): String? =
    when (HostFolderPath.windowsNameProblem(name.trim(), platform)) {
        HostFolderPath.WindowsNameProblem.CHARACTERS ->
            YuyuStrings.t("Folder name cannot contain < > : \" / \\ | ? * on Windows.")
        HostFolderPath.WindowsNameProblem.ENDING ->
            YuyuStrings.t("Folder name cannot end with a period or space on Windows.")
        HostFolderPath.WindowsNameProblem.RESERVED -> YuyuStrings.t("That folder name is reserved on Windows.")
        null -> null
    }

private fun mergePathCompletions(base: PathCompletion, hidden: PathCompletion?): PathCompletion {
    if (hidden == null || hidden.folder != base.folder) return base
    val seen = LinkedHashSet<String>()
    val merged = ArrayList<PathCompletion.Entry>(base.entries.size + hidden.entries.size)
    for (entry in base.entries) {
        if (seen.add(entry.name)) merged.add(entry)
    }
    for (entry in hidden.entries) {
        if (seen.add(entry.name)) merged.add(entry)
    }
    return base.copy(entries = merged)
}

private fun folderSeparatorOf(path: String): Char =
    if (path.contains('\\') && !path.contains('/')) '\\' else '/'

private fun joinFolderPath(folder: String, name: String): String {
    val sep = folderSeparatorOf(folder)
    return if (folder.endsWith(sep)) "$folder$name" else "$folder$sep$name"
}

private fun parentFolderOf(folder: String): String? {
    val sep = folderSeparatorOf(folder)
    var trimmed = folder
    while (trimmed.length > 1 && trimmed.endsWith(sep)) {
        trimmed = trimmed.dropLast(1)
    }
    val cut = trimmed.lastIndexOf(sep)
    if (cut < 0) return null
    val parent = trimmed.substring(0, cut + 1)
    if (parent == trimmed || parent.isEmpty()) return null
    return if (parent.length > 1 && !parent.endsWith(":\\")) parent.dropLast(1) else parent
}

private fun shortenWithHome(path: String, home: String?): String {
    if (home.isNullOrBlank()) return path
    val sep = folderSeparatorOf(home)
    return when {
        path == home -> "~"
        path.startsWith("$home$sep") -> "~${path.removePrefix(home)}"
        else -> path
    }
}
