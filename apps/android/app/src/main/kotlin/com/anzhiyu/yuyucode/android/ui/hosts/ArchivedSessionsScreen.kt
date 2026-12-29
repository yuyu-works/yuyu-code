package com.anzhiyu.yuyucode.android.ui.hosts
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.ThemeBackgroundLayer
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.DustKey
import com.anzhiyu.yuyucode.android.ui.common.DustPart
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.LocalDustCoordinator
import com.anzhiyu.yuyucode.android.ui.common.DashedFolderMark
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.SessionIdCopyActions
import com.anzhiyu.yuyucode.android.ui.common.SwipeRevealRow
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import com.anzhiyu.yuyucode.android.ui.common.swipeRevealSemantics
import com.anzhiyu.yuyucode.android.ui.common.copySessionIdToClipboard
import com.anzhiyu.yuyucode.android.ui.common.dustAnchor
import com.anzhiyu.yuyucode.android.ui.home.SessionAgentBubble
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.home.formatRelativeClock
import com.anzhiyu.yuyucode.android.ui.projects.formatYearMonthHeader
import com.anzhiyu.yuyucode.android.ui.session.SessionBackButton
import com.anzhiyu.yuyucode.kit.model.ArchivedDateBucket
import com.anzhiyu.yuyucode.kit.model.ArchivedDateGroup
import com.anzhiyu.yuyucode.kit.model.ArchivedProjectFilter
import com.anzhiyu.yuyucode.kit.model.ArchivedSessionsModel
import com.anzhiyu.yuyucode.kit.model.YuyuThemeBackgroundRegion
import com.anzhiyu.yuyucode.kit.model.SessionSummary

/**
 * Redesigned Archived Sessions screen (1:1 parity with iOS `ArchivedSessionsView.swift` PR #122):
 * - Search bar (`Search N archived`) with highlighted matching query words
 * - Horizontal Project (`ProjectIconMark` / `No project` + counts) and Agent (`AgentMark` + counts) filter chips
 * - Date-grouped sections (`Today`, `Yesterday`, `Earlier this week`, Month)
 * - Compact rows with `AgentMark`, Bot tag, project mark, relative archive time, quiet Restore & Delete icon buttons
 * - RowDust dissolve on single & batch delete, read-only preview on tap
 * - `Select` batch mode (`N selected`, `All`/`None`, per-group select, floating bottom `Restore` / `Delete` bar)
 */
@Composable
fun ArchivedSessionsRedesignScreen(
    app: AppModel,
    host: HostModel,
    initialProjectPath: String? = null,
    initialNoProject: Boolean = false,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val dustCoordinator = LocalDustCoordinator.current

    val hostState by host.state.collectAsState()
    val online = hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val allArchived = hostState.archivedSessions

    var projectFilter by remember(host.id, initialProjectPath, initialNoProject) {
        mutableStateOf<ArchivedProjectFilter>(
            when {
                initialNoProject -> ArchivedProjectFilter.NoProject
                !initialProjectPath.isNullOrBlank() -> ArchivedProjectFilter.Project(initialProjectPath)
                else -> ArchivedProjectFilter.All
            },
        )
    }
    var agentFilter by remember(host.id) { mutableStateOf<String?>(null) }
    var query by remember(host.id) { mutableStateOf("") }
    var selecting by remember(host.id) { mutableStateOf(false) }
    var selectedIds by remember(host.id) { mutableStateOf<Set<String>>(emptySet()) }
    var deletingOne by remember { mutableStateOf<SessionSummary?>(null) }
    var confirmingBatchDelete by remember { mutableStateOf(false) }
    var openedSwipeKey by remember { mutableStateOf<String?>(null) }
    var projectMenuOpen by remember { mutableStateOf(false) }
    var agentMenuOpen by remember { mutableStateOf(false) }

    val searchWords = remember(query) { ArchivedSessionsModel.queryWords(query) }
    val shown = remember(allArchived, projectFilter, agentFilter, query, hostState.projects, hostState.agents) {
        ArchivedSessionsModel.filter(
            sessions = allArchived,
            project = projectFilter,
            agentId = agentFilter,
            query = query,
            projectName = { hostState.projectName(it) },
            agentName = { hostState.agentName(it) },
        )
    }
    val groups = remember(shown, langVersion) {
        ArchivedSessionsModel.groupByDate(shown, locale = YuyuStrings.activeLocale())
    }
    val projectFacets = remember(allArchived, hostState.projects, langVersion) {
        ArchivedSessionsModel.projectFacets(
            sessions = allArchived,
            projectName = { hostState.projectName(it) },
            noProjectLabel = YuyuStrings.t("No project"),
            locale = YuyuStrings.activeLocale(),
        )
    }
    val agentFacets = remember(allArchived, projectFilter, hostState.projects, hostState.agents) {
        val scoped = ArchivedSessionsModel.filter(
            sessions = allArchived,
            project = projectFilter,
            agentId = null,
            query = "",
            projectName = { hostState.projectName(it) },
            agentName = { hostState.agentName(it) },
        )
        ArchivedSessionsModel.agentFacets(scoped, agentName = { hostState.agentName(it) })
    }

    val visibleIds = remember(shown) { shown.map { it.id }.toSet() }
    val activeSelectedIds = remember(selectedIds, visibleIds) { selectedIds.intersect(visibleIds) }
    val hasActiveFilter = projectFilter != ArchivedProjectFilter.All || agentFilter != null || searchWords.isNotEmpty()

    LaunchedEffect(allArchived.isEmpty()) {
        if (allArchived.isEmpty() && selecting) {
            selecting = false
            selectedIds = emptySet()
        }
    }

    fun exitSelection() {
        selecting = false
        selectedIds = emptySet()
    }

    fun restoreSessions(ids: List<String>) {
        if (ids.isEmpty()) return
        scope.launch {
            var restored = 0
            for (sid in ids) {
                runCatching { host.client.unarchive(sid) }.onSuccess { restored++ }
            }
            host.refreshAll()
            if (restored > 0) {
                app.showToast(
                    message = if (restored == 1) {
                        YuyuStrings.t("Session restored")
                    } else {
                        YuyuStrings.tf("Restored %d sessions", restored)
                    },
                    actionLabel = if (restored == 1) YuyuStrings.t("Undo") else null,
                    onAction = if (restored == 1) {
                        { host.archiveSession(ids.first()) }
                    } else null,
                )
            }
        }
    }

    fun deleteSingle(summary: SessionSummary) {
        if (dustCoordinator != null) {
            dustCoordinator.deleteSession(host, summary.id, context)
        } else {
            host.deleteSession(summary.id)
        }
    }

    fun deleteBatch(ids: List<String>) {
        exitSelection()
        ids.forEach { sid ->
            if (dustCoordinator != null) {
                dustCoordinator.deleteSession(host, sid, context)
            } else {
                host.deleteSession(sid)
            }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        ThemeBackgroundLayer(region = YuyuThemeBackgroundRegion.WINDOW)
        Column(modifier = Modifier.fillMaxSize()) {
            // Top bar
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .topSafeInsetPadding(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(54.dp)
                        .padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (selecting) {
                        TextButton(onClick = ::exitSelection) {
                            Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                        }
                    } else {
                        SessionBackButton(otherWaitingCount = 0, onClick = onBack)
                    }

                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .padding(horizontal = 6.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            text = if (selecting) {
                                if (activeSelectedIds.isNotEmpty()) {
                                    YuyuStrings.tf("%d selected", activeSelectedIds.size)
                                } else {
                                    YuyuStrings.t("Select sessions")
                                }
                            } else {
                                YuyuStrings.t("Archived sessions")
                            },
                            style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                            maxLines = 1,
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            HostSystemIcon(system = hostState.platform, size = 11.dp, tint = colors.ink3)
                            val countSuffix = when {
                                selecting -> when (val pf = projectFilter) {
                                    ArchivedProjectFilter.All -> null
                                    ArchivedProjectFilter.NoProject -> YuyuStrings.t("No project")
                                    is ArchivedProjectFilter.Project -> hostState.projectName(pf.path)
                                }
                                hasActiveFilter -> YuyuStrings.tf("%d matches", shown.size)
                                else -> allArchived.size.toString()
                            }
                            Text(
                                text = if (countSuffix != null) "${hostState.name} · $countSuffix" else hostState.name,
                                style = YuyuType.tag,
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }

                    if (selecting) {
                        val allSelected = shown.isNotEmpty() && activeSelectedIds.size == shown.size
                        TextButton(
                            enabled = shown.isNotEmpty(),
                            onClick = {
                                selectedIds = if (allSelected) emptySet() else shown.map { it.id }.toSet()
                            },
                        ) {
                            Text(
                                text = if (allSelected) YuyuStrings.t("None") else YuyuStrings.t("All"),
                                color = if (shown.isNotEmpty()) colors.primaryInk else colors.faint,
                            )
                        }
                    } else if (allArchived.isNotEmpty()) {
                        TextButton(
                            onClick = {
                                selectedIds = emptySet()
                                selecting = true
                            },
                        ) {
                            Text(YuyuStrings.t("Select"), color = colors.primaryInk)
                        }
                    } else {
                        Spacer(modifier = Modifier.width(48.dp))
                    }
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            }

            // Search bar
            if (allArchived.isNotEmpty()) {
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                    shape = RoundedCornerShape(14.dp),
                    color = colors.card,
                    border = BorderStroke(0.5.dp, colors.line),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Search, size = 15.dp, tint = colors.ink3)
                        Box(modifier = Modifier.weight(1f)) {
                            if (query.isEmpty()) {
                                Text(
                                    text = YuyuStrings.tf("Search %d archived", allArchived.size),
                                    style = YuyuType.facts,
                                    color = colors.faint,
                                    maxLines = 1,
                                )
                            }
                            BasicTextField(
                                value = query,
                                onValueChange = { query = it },
                                singleLine = true,
                                textStyle = YuyuType.facts.copy(color = colors.ink),
                                cursorBrush = SolidColor(colors.control),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        if (query.isNotEmpty()) {
                            Box(
                                modifier = Modifier
                                    .size(20.dp)
                                    .clip(CircleShape)
                                    .background(colors.subtle)
                                    .clickable { query = "" },
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Close, size = 11.dp, tint = colors.ink3)
                            }
                        }
                    }
                }
            }

            // Horizontal Project & Agent filter chips (hidden in batch select mode)
            if (!selecting && allArchived.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp, vertical = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    // Project filter chip + DropdownMenu
                    if (projectFacets.size > 1 ||
                        projectFacets.firstOrNull()?.filter == ArchivedProjectFilter.NoProject ||
                        projectFilter != ArchivedProjectFilter.All
                    ) {
                        val active = projectFilter != ArchivedProjectFilter.All
                        Box {
                            ArchivedFilterChip(
                                active = active,
                                label = when (val pf = projectFilter) {
                                    ArchivedProjectFilter.All -> YuyuStrings.t("Project")
                                    ArchivedProjectFilter.NoProject -> YuyuStrings.t("No project")
                                    is ArchivedProjectFilter.Project -> hostState.projectName(pf.path)
                                },
                                leading = {
                                    when (val pf = projectFilter) {
                                        ArchivedProjectFilter.All -> YuyuIconView(icon = YuyuIcon.Folder, size = 14.dp, tint = colors.ink2)
                                        ArchivedProjectFilter.NoProject -> DashedFolderMark(size = 14.dp, color = colors.primaryInk)
                                        is ArchivedProjectFilter.Project -> ProjectIconMark(
                                            icon = hostState.projectIcon(pf.path),
                                            size = 14.dp,
                                            isRepository = hostState.project(pf.path)?.isRepository == true,
                                        )
                                    }
                                },
                                onClick = { projectMenuOpen = true },
                                onClear = if (active) {
                                    { projectFilter = ArchivedProjectFilter.All }
                                } else null,
                            )
                            DropdownMenu(
                                expanded = projectMenuOpen,
                                onDismissRequest = { projectMenuOpen = false },
                            ) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.tf("All projects (%d)", allArchived.size), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                    trailingIcon = if (projectFilter == ArchivedProjectFilter.All) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        projectMenuOpen = false
                                        projectFilter = ArchivedProjectFilter.All
                                    },
                                )
                                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                                projectFacets.forEach { facet ->
                                    val selected = projectFilter == facet.filter
                                    DropdownMenuItem(
                                        text = {
                                            Text(
                                                text = "${facet.name} (${facet.count})",
                                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                                color = colors.ink,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        },
                                        leadingIcon = {
                                            when (val f = facet.filter) {
                                                ArchivedProjectFilter.NoProject -> DashedFolderMark(size = 15.dp, color = colors.iconInk)
                                                is ArchivedProjectFilter.Project -> ProjectIconMark(
                                                    icon = hostState.projectIcon(f.path),
                                                    size = 15.dp,
                                                    isRepository = hostState.project(f.path)?.isRepository == true,
                                                )
                                                ArchivedProjectFilter.All -> YuyuIconView(icon = YuyuIcon.Folder, size = 15.dp, tint = colors.ink2)
                                            }
                                        },
                                        trailingIcon = if (selected) {
                                            { YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control) }
                                        } else null,
                                        onClick = {
                                            projectMenuOpen = false
                                            projectFilter = facet.filter
                                        },
                                    )
                                }
                            }
                        }
                    }

                    // Agent filter chip + DropdownMenu
                    if (agentFacets.size > 1 || agentFilter != null) {
                        val active = agentFilter != null
                        Box {
                            ArchivedFilterChip(
                                active = active,
                                label = agentFilter?.let { hostState.agentName(it) } ?: YuyuStrings.t("Agent"),
                                leading = {
                                    val af = agentFilter
                                    if (af != null) {
                                        AgentMark(agentId = af, size = 14.dp)
                                    } else {
                                        YuyuIconView(icon = YuyuIcon.Bot, size = 14.dp, tint = colors.ink2)
                                    }
                                },
                                onClick = { agentMenuOpen = true },
                                onClear = if (active) {
                                    { agentFilter = null }
                                } else null,
                            )
                            DropdownMenu(
                                expanded = agentMenuOpen,
                                onDismissRequest = { agentMenuOpen = false },
                            ) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("All agents"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                    trailingIcon = if (agentFilter == null) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        agentMenuOpen = false
                                        agentFilter = null
                                    },
                                )
                                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                                agentFacets.forEach { facet ->
                                    val selected = agentFilter == facet.agentId
                                    DropdownMenuItem(
                                        text = {
                                            Text(
                                                text = "${facet.name} (${facet.count})",
                                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                                color = colors.ink,
                                            )
                                        },
                                        leadingIcon = { AgentMark(agentId = facet.agentId, size = 15.dp) },
                                        trailingIcon = if (selected) {
                                            { YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control) }
                                        } else null,
                                        onClick = {
                                            agentMenuOpen = false
                                            agentFilter = facet.agentId
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Empty state or date-grouped archived sessions list
            if (shown.isEmpty()) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(horizontal = 24.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuIconView(
                            icon = if (hasActiveFilter) YuyuIcon.Search else YuyuIcon.Archive,
                            size = 30.dp,
                            tint = colors.ink3,
                        )
                        Text(
                            text = if (hasActiveFilter) {
                                YuyuStrings.t("No matching archived sessions")
                            } else {
                                YuyuStrings.t("No archived sessions")
                            },
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                        )
                        if (hasActiveFilter) {
                            YuyuButton(
                                text = YuyuStrings.t("Clear filters"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = {
                                    projectFilter = ArchivedProjectFilter.All
                                    agentFilter = null
                                    query = ""
                                },
                            )
                        }
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    contentPadding = PaddingValues(bottom = if (selecting) 104.dp else 28.dp),
                ) {
                    val uniqueGroups = LazyListKeyUtils.deduplicateAcrossSections(
                        sections = groups.map { it.bucket to it.sessions },
                        keyOf = { it.id },
                    )
                    uniqueGroups.forEach { (bucket, groupSessions) ->
                        item(key = "grp_$bucket") {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(start = 20.dp, end = 14.dp, top = 14.dp, bottom = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = archivedBucketTitle(bucket),
                                    style = YuyuType.section.copy(fontSize = 14.sp),
                                    color = colors.ink2,
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = groupSessions.size.toString(),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                                Spacer(modifier = Modifier.weight(1f))
                                if (selecting) {
                                    val groupIds = groupSessions.map { it.id }.toSet()
                                    val allInGroup = groupIds.all { it in selectedIds }
                                    Text(
                                        text = if (allInGroup) YuyuStrings.t("Deselect") else YuyuStrings.t("Select"),
                                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                        color = colors.primaryInk,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(8.dp))
                                            .clickable {
                                                selectedIds = if (allInGroup) {
                                                    selectedIds - groupIds
                                                } else {
                                                    selectedIds + groupIds
                                                }
                                            }
                                            .padding(horizontal = 8.dp, vertical = 4.dp),
                                    )
                                }
                            }
                        }

                        itemsIndexed(
                            items = groupSessions,
                            key = { _, s -> "arch_${bucket}_${s.id}" },
                        ) { idx, summary ->
                            val isSelected = summary.id in selectedIds
                            ArchivedSessionRowItem(
                                host = host,
                                summary = summary,
                                projectLabel = if (summary.scratch) YuyuStrings.t("No project") else hostState.projectName(summary.projectPath),
                                projectIcon = if (summary.scratch) null else hostState.projectIcon(summary.projectPath),
                                projectIsRepository = !summary.scratch && hostState.projects.firstOrNull { it.path == summary.projectPath }?.isRepository == true,
                                searchWords = searchWords,
                                online = online,
                                selecting = selecting,
                                selected = isSelected,
                                showTopDivider = idx > 0,
                                openedSwipeKey = openedSwipeKey,
                                onOpenedSwipeKeyChange = { openedSwipeKey = it },
                                onTap = {
                                    if (selecting) {
                                        selectedIds = if (isSelected) selectedIds - summary.id else selectedIds + summary.id
                                    } else {
                                        onNavigate(AppRoute.Session(SessionRef(host.id, summary.id)))
                                    }
                                },
                                onRestore = { restoreSessions(listOf(summary.id)) },
                                onDelete = { deletingOne = summary },
                                onCopySessionId = SessionIdCopyActions.sessionIdToCopy(summary)?.let { sid ->
                                    { copySessionIdToClipboard(context = context, app = app, sessionId = sid) }
                                },
                                onStartSelect = {
                                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                    selecting = true
                                    selectedIds = setOf(summary.id)
                                },
                            )
                        }
                    }
                }
            }
        }

        // Batch floating bottom action bar in Select mode
        if (selecting) {
            val count = activeSelectedIds.size
            Surface(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                shape = RoundedCornerShape(24.dp),
                color = colors.card.copy(alpha = 0.96f),
                border = BorderStroke(0.5.dp, colors.line),
                shadowElevation = 10.dp,
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = YuyuStrings.tf("%d selected", count),
                        style = YuyuType.buttonSmall,
                        color = colors.ink2,
                        modifier = Modifier.weight(1f),
                    )
                    YuyuButton(
                        text = if (count > 0) YuyuStrings.tf("Restore %d", count) else YuyuStrings.t("Restore"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = online && count > 0,
                        onClick = {
                            val ids = activeSelectedIds.toList()
                            exitSelection()
                            restoreSessions(ids)
                        },
                    )
                    YuyuButton(
                        text = if (count > 0) YuyuStrings.tf("Delete %d", count) else YuyuStrings.t("Delete"),
                        style = YuyuButtonStyle.Danger,
                        compact = true,
                        enabled = online && count > 0,
                        onClick = { confirmingBatchDelete = true },
                    )
                }
            }
        }
    }

    // Single delete confirmation
    deletingOne?.let { target ->
        AlertDialog(
            onDismissRequest = { deletingOne = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.tf("Delete “%@”?", target.displayTitle),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = YuyuStrings.tf("The conversation is deleted from %@. This can’t be undone.", hostState.name),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            dismissButton = {
                TextButton(onClick = { deletingOne = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val s = target
                        deletingOne = null
                        deleteSingle(s)
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.danger)
                }
            },
        )
    }

    // Batch delete confirmation
    if (confirmingBatchDelete) {
        val count = activeSelectedIds.size
        AlertDialog(
            onDismissRequest = { confirmingBatchDelete = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.tf("Delete %d archived sessions?", count),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = YuyuStrings.tf("These conversations are permanently deleted from %@. This can’t be undone.", hostState.name),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            dismissButton = {
                TextButton(onClick = { confirmingBatchDelete = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val ids = activeSelectedIds.toList()
                        confirmingBatchDelete = false
                        deleteBatch(ids)
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.danger)
                }
            },
        )
    }
}

@Composable
private fun ArchivedFilterChip(
    active: Boolean,
    label: String,
    leading: @Composable () -> Unit,
    onClick: () -> Unit,
    onClear: (() -> Unit)?,
) {
    val colors = Palette.colors
    Surface(
        shape = CircleShape,
        color = if (active) colors.controlTint else colors.card,
        border = BorderStroke(0.5.dp, if (active) colors.control.copy(alpha = 0.4f) else colors.line),
        modifier = Modifier
            .clip(CircleShape)
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(start = 10.dp, end = if (onClear != null) 6.dp else 10.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            leading()
            Text(
                text = label,
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = if (active) colors.primaryInk else colors.ink2,
                maxLines = 1,
            )
            if (onClear != null) {
                Box(
                    modifier = Modifier
                        .size(18.dp)
                        .clip(CircleShape)
                        .clickable(onClick = onClear),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Close, size = 11.dp, tint = colors.primaryInk)
                }
            } else {
                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 11.dp, tint = colors.ink3)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ArchivedSessionRowItem(
    host: HostModel,
    summary: SessionSummary,
    projectLabel: String,
    projectIcon: com.anzhiyu.yuyucode.kit.model.ProjectIcon?,
    projectIsRepository: Boolean,
    searchWords: List<String>,
    online: Boolean,
    selecting: Boolean,
    selected: Boolean,
    showTopDivider: Boolean,
    openedSwipeKey: String?,
    onOpenedSwipeKeyChange: (String?) -> Unit,
    onTap: () -> Unit,
    onRestore: () -> Unit,
    onDelete: () -> Unit,
    onCopySessionId: (() -> Unit)?,
    onStartSelect: () -> Unit,
) {
    val colors = Palette.colors
    var menuOpen by remember(summary.id) { mutableStateOf(false) }
    val dustKey = DustKey.session(host.id, summary.id)

    val trailingSwipe = if (!selecting && online) {
        listOf(
            SwipeRowAction(
                icon = YuyuIcon.Undo,
                label = YuyuStrings.t("Restore"),
                backgroundColor = colors.control,
                onClick = onRestore,
            ),
            SwipeRowAction(
                icon = YuyuIcon.Trash,
                label = YuyuStrings.t("Delete"),
                backgroundColor = colors.danger,
                onClick = onDelete,
            ),
        )
    } else emptyList()

    Column(modifier = Modifier.fillMaxWidth()) {
        if (showTopDivider) {
            HorizontalDivider(
                thickness = 0.5.dp,
                color = colors.lineSubtle,
                modifier = Modifier.padding(start = 56.dp, end = 16.dp),
            )
        }
        SwipeRevealRow(
            itemKey = "arch_${summary.id}",
            openedKey = openedSwipeKey,
            onOpenedKeyChange = onOpenedSwipeKeyChange,
            trailingActions = trailingSwipe,
            contentBackground = colors.app,
            idleBackground = Color.Transparent,
            modifier = Modifier.dustAnchor(key = dustKey, part = DustPart.Primary, background = colors.app),
        ) { isRevealed, close ->
            Box {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .swipeRevealSemantics()
                        .combinedClickable(
                            onClick = {
                                if (isRevealed || openedSwipeKey != null) {
                                    close()
                                    onOpenedSwipeKeyChange(null)
                                } else {
                                    onTap()
                                }
                            },
                            onLongClick = {
                                if (selecting) {
                                    onTap()
                                } else {
                                    menuOpen = true
                                }
                            },
                        )
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (selecting) {
                        Box(
                            modifier = Modifier
                                .size(22.dp)
                                .clip(CircleShape)
                                .background(if (selected) colors.control else colors.subtle)
                                .border(
                                    width = 1.dp,
                                    color = if (selected) colors.control else colors.line,
                                    shape = CircleShape,
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            if (selected) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 12.dp, tint = colors.onFill)
                            }
                        }
                    }

                    SessionAgentBubble(summary.agentId)

                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Text(
                            text = highlightQuery(summary.displayTitle, searchWords, colors.searchMark, colors.ink),
                            style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (summary.isBotWork) {
                                YuyuTag(text = summary.bot?.botName ?: YuyuStrings.t("Bot"))
                            }
                            if (summary.scratch) {
                                DashedFolderMark(size = 12.dp, color = colors.ink3)
                            } else {
                                ProjectIconMark(
                                    icon = projectIcon,
                                    size = 12.dp,
                                    defaultTint = colors.ink3,
                                    isRepository = projectIsRepository,
                                )
                            }
                            Text(
                                text = highlightQuery(projectLabel, searchWords, colors.searchMark, colors.ink3),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            Text("·", style = YuyuType.facts, color = colors.faint)
                            Text(
                                text = formatRelativeClock(summary.archivedAt ?: summary.updatedAt),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                maxLines = 1,
                            )
                        }
                    }

                    // Quiet Restore & Delete icon buttons when not in batch selection mode
                    if (!selecting) {
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Box(
                                modifier = Modifier
                                    .size(32.dp)
                                    .clip(CircleShape)
                                    .background(colors.subtle)
                                    .alpha(if (online) 1f else 0.45f)
                                    .clickable(enabled = online, onClick = onRestore),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Undo, size = 15.dp, tint = colors.ink2)
                            }
                            Box(
                                modifier = Modifier
                                    .size(32.dp)
                                    .clip(CircleShape)
                                    .background(colors.subtle)
                                    .alpha(if (online) 1f else 0.45f)
                                    .clickable(enabled = online, onClick = onDelete),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Trash, size = 15.dp, tint = colors.danger)
                            }
                        }
                    }
                }

                // Long-press context menu
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                ) {
                    DropdownMenuItem(
                        text = { Text(YuyuStrings.t("Open read-only"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                        leadingIcon = { YuyuIconView(icon = YuyuIcon.External, size = 16.dp, tint = colors.ink) },
                        onClick = {
                            menuOpen = false
                            onTap()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(YuyuStrings.t("Restore"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                        leadingIcon = { YuyuIconView(icon = YuyuIcon.Undo, size = 16.dp, tint = colors.ink) },
                        enabled = online,
                        onClick = {
                            menuOpen = false
                            onRestore()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(YuyuStrings.t("Select"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                        leadingIcon = { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.ink) },
                        onClick = {
                            menuOpen = false
                            onStartSelect()
                        },
                    )
                    if (onCopySessionId != null) {
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Copy session ID"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                            leadingIcon = { YuyuIconView(icon = YuyuIcon.Copy, size = 16.dp, tint = colors.ink) },
                            onClick = {
                                menuOpen = false
                                onCopySessionId()
                            },
                        )
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                    DropdownMenuItem(
                        text = { Text(YuyuStrings.t("Delete…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.danger) },
                        leadingIcon = { YuyuIconView(icon = YuyuIcon.Trash, size = 16.dp, tint = colors.danger) },
                        enabled = online,
                        onClick = {
                            menuOpen = false
                            onDelete()
                        },
                    )
                }
            }
        }
    }
}

private fun archivedBucketTitle(bucket: ArchivedDateBucket): String = when (bucket) {
    ArchivedDateBucket.Today -> YuyuStrings.t("Today")
    ArchivedDateBucket.Yesterday -> YuyuStrings.t("Yesterday")
    ArchivedDateBucket.ThisWeek -> YuyuStrings.t("Earlier this week")
    is ArchivedDateBucket.Month -> formatYearMonthHeader(bucket.yearMonth)
}

private fun highlightQuery(
    text: String,
    words: List<String>,
    highlightBg: Color,
    highlightFg: Color,
): AnnotatedString {
    if (words.isEmpty() || text.isEmpty()) return AnnotatedString(text)
    val ranges = ArchivedSessionsModel.matchRanges(text, words)
    if (ranges.isEmpty()) return AnnotatedString(text)
    return buildAnnotatedString {
        append(text)
        for (range in ranges) {
            val start = range.first.coerceIn(0, text.length)
            val end = (range.last + 1).coerceIn(start, text.length)
            if (start < end) {
                addStyle(
                    style = SpanStyle(
                        background = highlightBg,
                        color = highlightFg,
                        fontWeight = FontWeight.SemiBold,
                    ),
                    start = start,
                    end = end,
                )
            }
        }
    }
}
