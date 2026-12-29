package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.progressSemantics
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.artifacts.artifactKindPalette
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.artifactIconContent
import com.anzhiyu.yuyucode.android.ui.common.visibleReplyMarkdown
import com.anzhiyu.yuyucode.android.ui.home.formatShortAgo
import com.anzhiyu.yuyucode.kit.client.artifactFile
import com.anzhiyu.yuyucode.kit.client.readArtifact
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.model.AgentInboxArtifact
import com.anzhiyu.yuyucode.kit.model.ArtifactContent
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.DiffLine
import com.anzhiyu.yuyucode.kit.model.PlanItem
import com.anzhiyu.yuyucode.kit.model.SessionOutputs
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadState

/**
 * Clickable context chips rendered in the Decision Stage body (`Changes diff`, `Artifact`, `Recent thread`).
 * Tapping any chip opens [OverviewContextBottomSheet] directly on the matching tab.
 */
@Composable
internal fun ReviewContextChipsRow(
    diffFileCount: Int,
    diffAdded: Int,
    diffRemoved: Int,
    artifacts: List<AgentInboxArtifact>,
    hasThread: Boolean,
    onOpenDiff: () -> Unit,
    onOpenArtifact: (String) -> Unit,
    onOpenThread: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (diffFileCount == 0 && artifacts.isEmpty() && !hasThread) return
    val colors = Palette.colors

    Row(
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (diffFileCount > 0) {
            ContextChipPill(
                icon = YuyuIcon.Code,
                label = YuyuStrings.tf("Changes diff (%lld)", diffFileCount.toLong()),
                trailing = if (diffAdded > 0 || diffRemoved > 0) {
                    {
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (diffAdded > 0) {
                                Text("+$diffAdded", style = YuyuType.code.tabular, color = colors.added)
                            }
                            if (diffRemoved > 0) {
                                Text("−$diffRemoved", style = YuyuType.code.tabular, color = colors.removed)
                            }
                        }
                    }
                } else {
                    null
                },
                onClick = onOpenDiff,
            )
        }
        artifacts.take(2).forEach { art ->
            val chipKind = ArtifactKind.fromWireKind(art.kind)
            ContextChipPill(
                icon = artifactKindPalette(chipKind).symbolIcon,
                label = YuyuStrings.tf("Artifact · %@", art.title),
                onClick = { onOpenArtifact(art.id) },
            )
        }
        if (artifacts.size > 2) {
            ContextChipPill(
                icon = YuyuIcon.Artifacts,
                label = YuyuStrings.tf("Artifacts (%lld)", artifacts.size.toLong()),
                onClick = { onOpenArtifact(artifacts.first().id) },
            )
        }
        if (hasThread) {
            ContextChipPill(
                icon = YuyuIcon.Comment,
                label = YuyuStrings.t("Recent thread"),
                onClick = onOpenThread,
            )
        }
    }
}

@Composable
private fun ContextChipPill(
    icon: YuyuIcon,
    label: String,
    trailing: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        YuyuIconView(icon = icon, size = 13.dp, tint = colors.ink2)
        Text(
            text = label,
            style = YuyuType.facts.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        trailing?.invoke()
    }
}

/**
 * Native Material 3 half-screen [ModalBottomSheet] providing on-demand context preview
 * (`Changes diff` / `Artifact preview` / `Recent thread`) without leaving the decision stage.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun OverviewContextBottomSheet(
    subject: OverviewContextSubject,
    initialTab: OverviewContextTab,
    initialArtifactId: String?,
    sessionOutputs: SessionOutputs?,
    cachedTaskView: TaskView?,
    onOpenLink: (String) -> Unit,
    onDismiss: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false)
    val density = LocalDensity.current
    val screenHeightDp = with(density) { LocalWindowInfo.current.containerSize.height.toDp().value.toInt().coerceAtLeast(360) }

    var activeTab by remember(subject, initialTab) { mutableStateOf(initialTab) }
    var selectedArtifactId by remember(subject, initialArtifactId) { mutableStateOf(initialArtifactId) }
    var threadState by remember(subject.host.id, subject.sessionId) { mutableStateOf<ThreadState?>(null) }
    var threadLoading by remember(subject.host.id, subject.sessionId) { mutableStateOf(false) }
    var loadedTaskView by remember(subject.host.id, subject.taskId, cachedTaskView) { mutableStateOf(cachedTaskView) }
    var artifactContent by remember { mutableStateOf<ArtifactContent?>(null) }
    var artifactPreviewMarkdown by remember { mutableStateOf<String?>(null) }
    var artifactLoading by remember { mutableStateOf(false) }

    // Load thread snapshot lazily when the sheet opens for diff or recent thread.
    LaunchedEffect(subject.host.id, subject.sessionId) {
        val sid = subject.sessionId ?: return@LaunchedEffect
        if (!subject.host.isOnline) return@LaunchedEffect
        threadLoading = true
        val snap = runCatching { subject.host.client.open(sid) }.getOrNull()
        if (snap != null) {
            threadState = ThreadState.fromSnapshot(snap)
        }
        threadLoading = false
    }

    // Load task view if needed for workflow steps & document artifacts.
    LaunchedEffect(subject.host.id, subject.taskId) {
        val tid = subject.taskId ?: return@LaunchedEffect
        if (loadedTaskView != null || !subject.host.isOnline) return@LaunchedEffect
        loadedTaskView = runCatching { subject.host.client.task(tid) }.getOrNull()
    }

    val diffFiles = remember(threadState, subject.projectPath, subject.focusEntryId) {
        extractOverviewDiffFiles(threadState, subject.projectPath, subject.focusEntryId)
    }
    val recentMessages = remember(threadState) {
        extractOverviewRecentMessages(threadState)
    }
    val artifacts = remember(subject.extraArtifacts, loadedTaskView, sessionOutputs) {
        val byId = LinkedHashMap<String, AgentInboxArtifact>()
        subject.extraArtifacts.forEach { byId[it.id] = it }
        loadedTaskView?.rounds?.forEach { round ->
            round.document?.let { doc ->
                byId.putIfAbsent(doc.artifactId, AgentInboxArtifact(id = doc.artifactId, title = doc.title))
            }
        }
        sessionOutputs?.artifacts?.forEach { art ->
            byId.putIfAbsent(art.id, AgentInboxArtifact(id = art.id, title = art.title))
        }
        byId.values.toList()
    }
    val activeArtifact = remember(artifacts, selectedArtifactId) {
        artifacts.firstOrNull { it.id == selectedArtifactId } ?: artifacts.firstOrNull()
    }

    LaunchedEffect(activeTab, activeArtifact?.id, subject.host.id) {
        if (activeTab != OverviewContextTab.Artifact) return@LaunchedEffect
        val art = activeArtifact ?: run {
            artifactContent = null
            artifactPreviewMarkdown = null
            return@LaunchedEffect
        }
        if (!subject.host.isOnline) return@LaunchedEffect
        artifactLoading = true
        artifactPreviewMarkdown = null
        val loaded = runCatching { subject.host.client.readArtifact(art.id, art.version) }.getOrNull()
        artifactContent = loaded
        if (loaded != null && !loaded.isUnknown) {
            val mdFile = loaded.files.firstOrNull {
                it.path.endsWith(".md", ignoreCase = true) || it.path.endsWith(".txt", ignoreCase = true)
            }
            if (mdFile != null) {
                artifactPreviewMarkdown = runCatching {
                    subject.host.client.artifactFile(art.id, loaded.version, mdFile.path).decodeToString()
                }.getOrNull()
            } else if (loaded.html.isNotBlank()) {
                artifactPreviewMarkdown = loaded.html
                    .replace(Regex("<style[^>]*>[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), "")
                    .replace(Regex("<script[^>]*>[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), "")
                    .replace(Regex("<[^>]+>"), " ")
                    .replace(Regex("\\s+"), " ")
                    .trim()
                    .take(1500)
                    .takeIf { it.isNotBlank() }
            }
        }
        artifactLoading = false
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 320.dp, max = (screenHeightDp * 0.72f).dp)
                .navigationBarsPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                YuyuSegmentedControl(
                    options = listOf(
                        OverviewContextTab.Diff to YuyuStrings.t("Changes diff"),
                        OverviewContextTab.Artifact to YuyuStrings.t("Artifact preview"),
                        OverviewContextTab.Thread to YuyuStrings.t("Recent thread"),
                    ),
                    selected = activeTab,
                    onSelect = { activeTab = it },
                    modifier = Modifier.weight(1f),
                )
            }

            Spacer(Modifier.height(8.dp))
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            when (activeTab) {
                OverviewContextTab.Diff -> ContextDiffTabBody(
                    diffFiles = diffFiles,
                    subject = subject,
                    loading = threadLoading,
                    onOpenGit = {
                        onDismiss()
                        val sid = subject.sessionId
                        if (sid != null) {
                            onNavigate(AppRoute.SessionPanel(SessionRef(subject.host.id, sid), SessionPanelKind.Changes))
                        } else if (subject.projectPath.isNotBlank()) {
                            onNavigate(AppRoute.ProjectPanel(subject.host.id, subject.projectPath, SessionPanelKind.Changes))
                        }
                    },
                )
                OverviewContextTab.Artifact -> ContextArtifactTabBody(
                    artifacts = artifacts,
                    activeArtifact = activeArtifact,
                    content = artifactContent,
                    previewMarkdown = artifactPreviewMarkdown,
                    onOpenLink = onOpenLink,
                    loading = artifactLoading,
                    onSelectArtifact = { selectedArtifactId = it },
                    onOpenFull = { artId ->
                        onDismiss()
                        onNavigate(AppRoute.Artifact(subject.host.id, artId))
                    },
                )
                OverviewContextTab.Thread -> ContextThreadTabBody(
                    subject = subject,
                    onOpenLink = onOpenLink,
                    sessionOutputs = sessionOutputs,
                    taskView = loadedTaskView,
                    recentMessages = recentMessages,
                    loading = threadLoading,
                )
            }
        }
    }
}

@Composable
private fun ContextDiffTabBody(
    diffFiles: List<OverviewParsedDiffFile>,
    subject: OverviewContextSubject,
    loading: Boolean,
    onOpenGit: () -> Unit,
) {
    val colors = Palette.colors
    if (loading && diffFiles.isEmpty() && subject.delivery == null) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(32.dp),
            contentAlignment = Alignment.Center,
        ) {
            DotMatrix(Modifier.progressSemantics(), size = 20.dp, color = colors.ink3)
        }
        return
    }
    if (diffFiles.isEmpty() && (subject.delivery?.files ?: 0) <= 0) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(32.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = YuyuStrings.t("No code diff for this item"),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }
        return
    }

    val diffKeys = remember(diffFiles) {
        LazyListKeyUtils.uniqueScopedKeys("diff", diffFiles) { it.path }
    }

    LazyColumn(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (diffFiles.isEmpty() && subject.delivery != null) {
            val d = subject.delivery
            item(key = "delivery_summary") {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.subtle)
                        .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("+${d.added ?: 0}", style = YuyuType.code.tabular, color = colors.added)
                        Text("−${d.removed ?: 0}", style = YuyuType.code.tabular, color = colors.removed)
                        Text(
                            YuyuStrings.tf("%lld files (overview)", (d.files ?: 0).toLong()),
                            style = YuyuType.facts,
                            color = colors.ink2,
                        )
                    }
                    if (!d.base.isNullOrBlank()) {
                        Text(
                            text = "${YuyuStrings.t("Base branch")}: ${d.base}",
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            }
        } else {
            itemsIndexed(diffFiles, key = { idx, _ -> diffKeys[idx] }) { _, file ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.card)
                        .border(0.5.dp, colors.line, RoundedCornerShape(10.dp)),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(colors.subtle)
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = file.displayPath,
                            style = YuyuType.code.copy(fontSize = 12.sp),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (file.added > 0) {
                            Text("+${file.added}", style = YuyuType.code.tabular, color = colors.added)
                        }
                        if (file.removed > 0) {
                            Text("−${file.removed}", style = YuyuType.code.tabular, color = colors.removed)
                        }
                    }
                    if (file.lines.isNotEmpty()) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                                .padding(vertical = 4.dp),
                        ) {
                            file.lines.forEach { dl ->
                                val lineBg = when (dl.kind) {
                                    DiffLine.Kind.ADDED -> colors.diffAdd
                                    DiffLine.Kind.REMOVED -> colors.diffDel
                                    DiffLine.Kind.CONTEXT -> Color.Transparent
                                }
                                val lineFg = when (dl.kind) {
                                    DiffLine.Kind.ADDED -> colors.added
                                    DiffLine.Kind.REMOVED -> colors.removed
                                    DiffLine.Kind.CONTEXT -> colors.ink2
                                }
                                Text(
                                    text = dl.text,
                                    style = YuyuType.code.copy(fontSize = 11.5.sp),
                                    color = lineFg,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(lineBg)
                                        .padding(horizontal = 10.dp, vertical = 1.dp),
                                )
                            }
                        }
                    }
                }
            }
        }

        if (subject.sessionId != null || subject.projectPath.isNotBlank()) {
            item(key = "open_git") {
                YuyuButton(
                    text = YuyuStrings.t("View full diff in Git"),
                    icon = YuyuIcon.Branch,
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = onOpenGit,
                )
            }
        }
    }
}

@Composable
private fun ContextArtifactTabBody(
    artifacts: List<AgentInboxArtifact>,
    activeArtifact: AgentInboxArtifact?,
    content: ArtifactContent?,
    previewMarkdown: String?,
    onOpenLink: (String) -> Unit,
    loading: Boolean,
    onSelectArtifact: (String) -> Unit,
    onOpenFull: (String) -> Unit,
) {
    val colors = Palette.colors
    if (activeArtifact == null) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(32.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = YuyuStrings.t("No artifacts linked to this item"),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }
        return
    }

    LazyColumn(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (artifacts.size > 1) {
            item(key = "art_pills") {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(LazyListKeyUtils.deduplicateByKey(artifacts) { it.id }, key = { "art:${it.id}" }) { art ->
                        val selected = art.id == activeArtifact.id
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (selected) colors.inkFill else colors.subtle)
                                .border(0.5.dp, if (selected) colors.inkFill else colors.line, RoundedCornerShape(999.dp))
                                .clickable { onSelectArtifact(art.id) }
                                .padding(horizontal = 10.dp, vertical = 5.dp),
                        ) {
                            Text(
                                text = art.title,
                                style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                color = if (selected) colors.onFill else colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }

        item(key = "art_bar") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = activeArtifact.title,
                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                YuyuButton(
                    text = YuyuStrings.t("Open full viewer"),
                    icon = YuyuIcon.External,
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = { onOpenFull(activeArtifact.id) },
                )
            }
        }

        item(key = "art_preview") {
            if (loading) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 24.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    DotMatrix(Modifier.progressSemantics(), size = 20.dp, color = colors.ink3)
                }
            } else {
                val previewText = previewMarkdown?.trim()?.takeIf { it.isNotEmpty() }
                val isUnknown = content?.isUnknown == true ||
                    (content == null && activeArtifact.kind != null && ArtifactKind.fromWireKind(activeArtifact.kind) == ArtifactKind.UNKNOWN)
                if (isUnknown) {
                    val rawType = content?.unknownTypeName ?: activeArtifact.kind?.trim()?.takeIf { it.isNotEmpty() }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("This Kettu can't show it yet"),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                        )
                        Text(
                            text = YuyuStrings.t("It was made with a newer Kettu. Update this app to see it, or open it on your computer."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        if (rawType != null) {
                            Text(
                                text = rawType.take(32),
                                style = YuyuType.tag,
                                color = colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                } else if (previewText != null) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                            .padding(12.dp),
                    ) {
                        YuyuMarkdown(markdown = previewText.take(4000), onLinkClick = onOpenLink)
                    }
                } else {
                    val meta = buildList {
                        val rawType = content?.type?.name?.takeIf { it.isNotBlank() }
                            ?: activeArtifact.kind?.takeIf { it.isNotBlank() }
                        val resolvedKind = ArtifactKind.fromWireKind(rawType)
                        if (rawType != null) {
                            add(
                                if (resolvedKind != ArtifactKind.UNKNOWN) {
                                    com.anzhiyu.yuyucode.android.ui.artifacts.artifactKindShortName(resolvedKind)
                                } else {
                                    rawType
                                },
                            )
                        }
                        content?.version?.let { add("v$it") }
                        val count = content?.files?.size ?: 0
                        if (count > 0) add(YuyuStrings.tf("%lld files (overview)", count.toLong()))
                    }.joinToString(" · ")
                    Text(
                        text = meta.ifBlank { YuyuStrings.t("Artifact") },
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }
        }
    }
}

@Composable
private fun ContextThreadTabBody(
    subject: OverviewContextSubject,
    onOpenLink: (String) -> Unit,
    sessionOutputs: SessionOutputs?,
    taskView: TaskView?,
    recentMessages: List<OverviewRecentMessage>,
    loading: Boolean,
) {
    val colors = Palette.colors
    val taskSummary = subject.taskId?.let { tid -> subject.hostState.tasks.firstOrNull { it.id == tid } }
    val goal = taskView?.text?.trim()?.takeIf { it.isNotEmpty() }
        ?: sessionOutputs?.reply?.visibleReplyMarkdown()?.lineSequence()?.firstOrNull { it.isNotBlank() }?.trim()

    val steps: List<Triple<String, Boolean, Boolean>> = remember(taskSummary, sessionOutputs) {
        when {
            taskSummary != null -> taskSummary.steps.map { step ->
                Triple(
                    step.name.ifBlank { step.id },
                    step.state == StepState.DONE,
                    step.state == StepState.RUNNING || step.state == StepState.NEEDS_YOU,
                )
            }
            !sessionOutputs?.plan.isNullOrEmpty() -> sessionOutputs!!.plan!!.map { p ->
                Triple(
                    p.content,
                    p.status == PlanItem.Status.COMPLETED,
                    p.status == PlanItem.Status.IN_PROGRESS,
                )
            }
            else -> emptyList()
        }
    }

    if (loading && goal == null && steps.isEmpty() && recentMessages.isEmpty()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(32.dp),
            contentAlignment = Alignment.Center,
        ) {
            DotMatrix(Modifier.progressSemantics(), size = 20.dp, color = colors.ink3)
        }
        return
    }

    if (goal == null && steps.isEmpty() && recentMessages.isEmpty()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(32.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = YuyuStrings.t("No recent conversation messages yet"),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }
        return
    }

    val recentMessageKeys = remember(recentMessages) {
        LazyListKeyUtils.uniqueScopedKeys("msg", recentMessages) { it.id }
    }

    LazyColumn(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (goal != null) {
            item(key = "goal") {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        text = YuyuStrings.t("Current goal"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink3,
                    )
                    Text(
                        text = overviewMessageText(goal, onOpenLink),
                        inlineContent = artifactIconContent(colors.control),
                        style = YuyuType.body,
                        color = colors.ink,
                    )
                }
            }
        }
        if (steps.isNotEmpty()) {
            item(key = "steps") {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = YuyuStrings.t("Steps"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink3,
                    )
                    steps.forEach { (label, done, active) ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(14.dp)
                                    .clip(CircleShape)
                                    .background(
                                        when {
                                            done -> colors.successTint
                                            active -> colors.attTint
                                            else -> colors.subtle
                                        },
                                    )
                                    .border(
                                        0.5.dp,
                                        when {
                                            done -> colors.success
                                            active -> colors.attDot
                                            else -> colors.line
                                        },
                                        CircleShape,
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                if (done) {
                                    YuyuIconView(icon = YuyuIcon.Check, size = 9.dp, tint = colors.success)
                                }
                            }
                            Text(
                                text = label,
                                style = YuyuType.facts,
                                color = if (done) colors.ink3 else colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }
        itemsIndexed(recentMessages, key = { idx, _ -> recentMessageKeys[idx] }) { _, msg ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (msg.isUser) colors.subtle else colors.card)
                    .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (msg.isUser) YuyuStrings.t("You") else YuyuStrings.t("Agent"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink2,
                    )
                    msg.atMs?.let { ts ->
                        Text(
                            text = formatShortAgo(ts.toDouble()),
                            style = YuyuType.tag.tabular,
                            color = colors.ink3,
                        )
                    }
                }
                Text(
                    text = overviewMessageText(msg.text, onOpenLink),
                    inlineContent = artifactIconContent(colors.control),
                    style = YuyuType.body.copy(fontSize = 13.sp),
                    color = colors.ink,
                    maxLines = 8,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
