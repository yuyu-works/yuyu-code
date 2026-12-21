package com.anzhiyu.yuyucode.android.ui.home

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlinx.coroutines.withTimeoutOrNull
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.yuyuShadow
import com.anzhiyu.yuyucode.android.ui.common.quantizedCyclePhase
import com.anzhiyu.yuyucode.android.ui.common.remember30FpsTimeMsState
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.main.ComputerDot
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.kit.model.HomeProjectSorter
import com.anzhiyu.yuyucode.kit.model.HomeProjectStyle
import com.anzhiyu.yuyucode.kit.model.HomeSequenceOrder
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import kotlin.math.abs

// ============================================================================
// 首页按电脑分组模型、快照计算、H1 分组头、M1 配置菜单与双模式拖拽排序组件
// （1:1 对齐 iOS HomeHostGroups.swift）
// ============================================================================

/** 首页按电脑分组时，单台电脑下整理完毕的展示数据。 */
@Immutable
internal data class HomeHostProjectGroup(
    val host: HostModel,
    val hostState: HostUiState,
    /** 当前展示的项目行（已按排序偏好与空项目开关整理）。 */
    val items: List<HomeProject>,
    /** 因关闭「显示空项目」而被隐藏的空项目数。 */
    val hiddenEmptyCount: Int,
    /** 该电脑下可见非 `No project` 的项目数量（供组头展示计数）。 */
    val visibleProjectCount: Int,
    /** 该电脑下所有项目累计待审批数量（供折叠态摘要使用）。 */
    val waitingCount: Int,
    /** 该电脑下所有项目累计运行中数量（供折叠态摘要使用）。 */
    val runningCount: Int,
    /** 该电脑下最新活跃时间戳（供按最近活跃排序主机组使用）。 */
    val latestActivity: Double,
) {
    val id: String get() = host.id
}

/** 首页项目区的完整计算快照，统一支撑按电脑分组、平铺列表与编辑排序。 */
@Immutable
internal data class HomeProjectsSnapshot(
    /** 按电脑分组后的列表（多机 + 按电脑分组时渲染）。 */
    val groups: List<HomeHostProjectGroup>,
    /** 平铺或单机视图展示的项目列表（已应用排序与空项目过滤）。 */
    val flatItems: List<HomeProject>,
    /** 平铺编辑排序时使用的全量跨机项目列表（包含空项目与 No project，均支持跨机自由拖拽）。 */
    val allFlatEditableItems: List<HomeProject>,
    /** 标题行展示的可见项目数（不含 No project）。 */
    val visibleProjectCount: Int,
    /** 因关闭「显示空项目」而被隐藏的空项目总数。 */
    val hiddenEmptyCount: Int,
    /** 当前视图内用于计算活跃状态的所有已展示项目。 */
    val allDisplayedItems: List<HomeProject>,
) {
    companion object {
        /** 根据当前可见主机与用户展示偏好构建首页项目快照。 */
        fun build(
            hostPairs: List<Pair<HostModel, HostUiState>>,
            several: Boolean,
            layout: HomeProjectLayout,
            sort: HomeProjectSort,
            showEmpty: Boolean,
            flatOrder: List<String>,
        ): HomeProjectsSnapshot {
            val grouped = several && layout == HomeProjectLayout.COMPUTER

            // 1. 组装每台主机的分组模型（各主机内先按桌面 project.order，再按当前排序策略整理）
            val rawGroups = ArrayList<HomeHostProjectGroup>(hostPairs.size)
            val allRawItems = ArrayList<HomeProject>()
            for ((host, state) in hostPairs) {
                val hostRows = HomeProject.rowsForHost(host, state)
                allRawItems.addAll(hostRows)
                val sortedHostRows = HomeProjectSorter.sortProjects(
                    items = hostRows,
                    sort = sort,
                    keepNoProjectFirstInCustom = true,
                    descriptor = { it.sortable },
                )
                val filtered = if (showEmpty) sortedHostRows else sortedHostRows.filterNot { it.isEmptyProject }
                val hiddenCount = sortedHostRows.size - filtered.size
                val waiting = hostRows.sumOf { it.waitingCount }
                val running = hostRows.sumOf { it.runningCount }
                val latest = hostRows.maxOfOrNull { it.updatedAt } ?: 0.0
                rawGroups.add(
                    HomeHostProjectGroup(
                        host = host,
                        hostState = state,
                        items = filtered,
                        hiddenEmptyCount = hiddenCount,
                        visibleProjectCount = filtered.count { it.project != null },
                        waitingCount = waiting,
                        runningCount = running,
                        latestActivity = latest,
                    ),
                )
            }

            val orderedGroups = HomeProjectSorter.sortHosts(
                hosts = rawGroups,
                sort = sort,
                name = { it.hostState.name },
                latestActivity = { it.latestActivity },
            )

            // 2. 组装平铺 / 单机列表
            // 多机平铺：先应用本机跨机自定义序列 `flatOrder`（无记录时自然沿用主机顺序 + 各机桌面序），再按 `sort` 排序；
            // 单机视角：保留该机桌面顺序，`No project` 在自定义序下保持首位。
            val baseFlatAll = if (several) {
                HomeSequenceOrder.ordered(allRawItems, savedOrder = flatOrder) { it.id }
            } else {
                allRawItems
            }
            val sortedFlatAll = HomeProjectSorter.sortProjects(
                items = baseFlatAll,
                sort = sort,
                keepNoProjectFirstInCustom = true,
                descriptor = { it.sortable },
            )
            val flatVisible = if (showEmpty) sortedFlatAll else sortedFlatAll.filterNot { it.isEmptyProject }
            val hiddenEmpty = sortedFlatAll.size - flatVisible.size

            val displayed = if (grouped) orderedGroups.flatMap { it.items } else flatVisible
            val visibleCount = if (grouped) {
                orderedGroups.sumOf { it.visibleProjectCount }
            } else {
                flatVisible.count { it.project != null }
            }

            return HomeProjectsSnapshot(
                groups = orderedGroups,
                flatItems = flatVisible,
                allFlatEditableItems = sortedFlatAll,
                visibleProjectCount = visibleCount,
                hiddenEmptyCount = hiddenEmpty,
                allDisplayedItems = displayed,
            )
        }
    }
}

/** 主机在 `homeFolds` 中的折叠键，避免与会话/任务 ID 冲突。 */
internal fun homeHostFoldKey(hostId: String): String = "host:$hostId"

/** 首页分组头右侧使用的超简短连接状态文案，防止挤压长电脑名。 */
internal fun HostUiState.compactHeaderConnection(
    regionSnapshot: RelayRegionService.Snapshot = RelayRegionService.Snapshot(),
    main: String = Relay.MAIN,
    nowMs: Long = System.currentTimeMillis(),
): String {
    if (needsYuyuUpdate) return YuyuStrings.t("Update needed")
    if (linkVisual != HostLinkVisual.Online && isActivelyRestartingForUpdate(nowMs)) {
        return YuyuStrings.t("Updating…")
    }
    return when (effectiveLinkVisual(nowMs)) {
        HostLinkVisual.Online -> when (val r = reach) {
            is HostReach.Direct -> YuyuStrings.t("Local network")
            is HostReach.Relay -> {
                if (RelayDisplay.isOwnRelayRoute(r, this, regionSnapshot, main)) {
                    YuyuStrings.t("Your relay")
                } else {
                    val region = RelayDisplay.resolveOfficialRegionNameOrNull(
                        origin = r.origin,
                        snapshot = regionSnapshot,
                        main = main,
                        regionHint = r.region,
                        regionNames = r.regionNames,
                    )
                    if (region != null) {
                        YuyuStrings.tf("Official relay · %@", region)
                    } else {
                        YuyuStrings.t("Official relay")
                    }
                }
            }
            else -> YuyuStrings.t("Online")
        }
        HostLinkVisual.Connecting -> YuyuStrings.t("Connecting…")
        HostLinkVisual.Reconnecting -> YuyuStrings.t("Reconnecting…")
        HostLinkVisual.Failed -> YuyuStrings.t("Can’t connect")
        HostLinkVisual.Offline -> {
            val since = lastOnlineMs ?: disconnectedAtMs
            if (since != null && since > 0L) {
                YuyuStrings.tf("Offline · %@", formatShortAgo(since.toDouble(), nowMs))
            } else {
                YuyuStrings.t("Offline")
            }
        }
    }
}

// ============================================================================
// 方案 M1：Projects 标题栏与展示配置菜单
// ============================================================================

/** 首页 `Projects` 区域标题栏：项目数、非默认状态轻量胶囊（排序/隐藏空项目）与右侧 M1 配置菜单。 */
@Composable
internal fun HomeProjectsSectionBar(
    count: Int,
    several: Boolean,
    grouped: Boolean,
    style: HomeProjectStyle,
    layout: HomeProjectLayout,
    sort: HomeProjectSort,
    showEmptyProjects: Boolean,
    showBots: Boolean,
    hiddenEmptyCount: Int,
    allCollapsed: Boolean,
    hasCollapsibleSections: Boolean,
    onSelectStyle: (HomeProjectStyle) -> Unit,
    onSelectLayout: (HomeProjectLayout) -> Unit,
    onSelectSort: (HomeProjectSort) -> Unit,
    onToggleShowEmpty: () -> Unit,
    onToggleShowBots: () -> Unit,
    onToggleCollapseAll: () -> Unit,
    onOpenArchived: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 20.dp, end = 12.dp, top = 18.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .semantics(mergeDescendants = true) { heading() },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = YuyuStrings.t("Projects"),
                style = YuyuType.section.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink2,
                maxLines = 1,
                softWrap = false,
            )
            Text(
                text = count.toString(),
                style = YuyuType.facts.tabular,
                color = colors.faint,
                maxLines = 1,
                softWrap = false,
            )

            if (sort != HomeProjectSort.CUSTOM) {
                HomeDisplayStatusPill(
                    icon = if (sort == HomeProjectSort.RECENT) YuyuIcon.Clock else YuyuIcon.Sort,
                    text = if (sort == HomeProjectSort.RECENT) YuyuStrings.t("Recent") else YuyuStrings.t("Name"),
                )
            }
            if (!showEmptyProjects && hiddenEmptyCount > 0) {
                HomeDisplayStatusPill(
                    icon = null,
                    text = YuyuStrings.tf("%lld empty hidden", hiddenEmptyCount),
                )
            }
        }

        HomeProjectsDisplayMenu(
            several = several,
            grouped = grouped,
            style = style,
            layout = layout,
            sort = sort,
            showEmptyProjects = showEmptyProjects,
            showBots = showBots,
            allCollapsed = allCollapsed,
            hasCollapsibleSections = hasCollapsibleSections,
            onSelectStyle = onSelectStyle,
            onSelectLayout = onSelectLayout,
            onSelectSort = onSelectSort,
            onToggleShowEmpty = onToggleShowEmpty,
            onToggleShowBots = onToggleShowBots,
            onToggleCollapseAll = onToggleCollapseAll,
            onOpenArchived = onOpenArchived,
        )
    }
}

/** 标题旁展示非默认排序或隐藏空项目提示的紧凑胶囊。 */
@Composable
private fun HomeDisplayStatusPill(
    icon: YuyuIcon?,
    text: String,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .clip(CircleShape)
            .background(colors.subtle)
            .padding(horizontal = 7.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        if (icon != null) {
            YuyuIconView(icon = icon, size = 11.dp, tint = colors.ink3)
        }
        Text(
            text = text,
            style = YuyuType.tag.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium),
            color = colors.ink3,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** 方案 M1 扩展：Projects 标题行右侧的展示配置菜单，承载样式切换、布局分组、排序、空项目显示、批量折叠与编辑顺序。 */
@Composable
internal fun HomeProjectsDisplayMenu(
    several: Boolean,
    grouped: Boolean,
    style: HomeProjectStyle,
    layout: HomeProjectLayout,
    sort: HomeProjectSort,
    showEmptyProjects: Boolean,
    showBots: Boolean,
    allCollapsed: Boolean,
    hasCollapsibleSections: Boolean,
    onSelectStyle: (HomeProjectStyle) -> Unit,
    onSelectLayout: (HomeProjectLayout) -> Unit,
    onSelectSort: (HomeProjectSort) -> Unit,
    onToggleShowEmpty: () -> Unit,
    onToggleShowBots: () -> Unit,
    onToggleCollapseAll: () -> Unit,
    onOpenArchived: () -> Unit,
) {
    val colors = Palette.colors
    var mainMenuOpen by remember { mutableStateOf(false) }
    var mainMenuEverOpened by remember { mutableStateOf(false) }
    var sortMenuOpen by remember { mutableStateOf(false) }
    var sortMenuEverOpened by remember { mutableStateOf(false) }

    val optionsLabel = YuyuStrings.t("Project options")
    Box {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(CircleShape)
                .semantics { contentDescription = optionsLabel }
                .clickable {
                    mainMenuEverOpened = true
                    mainMenuOpen = true
                },
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.More, size = 17.dp, tint = colors.ink3)
        }

        // 一级展示配置菜单（懒挂载，首次点击前零 DropdownMenu 节点开销）
        if (mainMenuEverOpened || mainMenuOpen) {
            DropdownMenu(
                expanded = mainMenuOpen,
                onDismissRequest = { mainMenuOpen = false },
            ) {
            // 分节 1（单机与多机均常驻）：项目列表 ↔ 展开树样式单选组
            DropdownMenuItem(
                text = {
                    Text(
                        text = YuyuStrings.t("Project list"),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Folder, size = 16.dp, tint = colors.ink) },
                trailingIcon = if (style == HomeProjectStyle.DRILLDOWN) {
                    { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                } else null,
                onClick = {
                    mainMenuOpen = false
                    onSelectStyle(HomeProjectStyle.DRILLDOWN)
                },
            )
            DropdownMenuItem(
                text = {
                    Text(
                        text = YuyuStrings.t("Expandable tree"),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.FolderOpen, size = 16.dp, tint = colors.ink) },
                trailingIcon = if (style == HomeProjectStyle.TREE) {
                    { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                } else null,
                onClick = {
                    mainMenuOpen = false
                    onSelectStyle(HomeProjectStyle.TREE)
                },
            )
            HorizontalDivider(thickness = 0.5.dp, color = colors.line)

            // 分节 2：多台电脑且范围为 All 时提供「按电脑分组 / 平铺列表」
            if (several) {
                DropdownMenuItem(
                    text = {
                        Text(
                            text = YuyuStrings.t("By computer"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                    },
                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Computer, size = 16.dp, tint = colors.ink) },
                    trailingIcon = if (layout == HomeProjectLayout.COMPUTER) {
                        { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                    } else null,
                    onClick = {
                        mainMenuOpen = false
                        onSelectLayout(HomeProjectLayout.COMPUTER)
                    },
                )
                DropdownMenuItem(
                    text = {
                        Text(
                            text = YuyuStrings.t("Flat list"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                    },
                    leadingIcon = { YuyuIconView(icon = YuyuIcon.List, size = 16.dp, tint = colors.ink) },
                    trailingIcon = if (layout == HomeProjectLayout.FLAT) {
                        { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                    } else null,
                    onClick = {
                        mainMenuOpen = false
                        onSelectLayout(HomeProjectLayout.FLAT)
                    },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
            }

            // 分节 3：排序方式、显示空项目、批量折叠/展开
            DropdownMenuItem(
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(
                            text = YuyuStrings.t("Sort by"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                        Text(
                            text = sortLabel(sort),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Sort, size = 16.dp, tint = colors.ink) },
                trailingIcon = { YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint) },
                onClick = {
                    mainMenuOpen = false
                    sortMenuEverOpened = true
                    sortMenuOpen = true
                },
            )
            DropdownMenuItem(
                text = {
                    Text(
                        text = YuyuStrings.t("Show empty projects"),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Eye, size = 16.dp, tint = colors.ink) },
                trailingIcon = if (showEmptyProjects) {
                    { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                } else null,
                onClick = {
                    mainMenuOpen = false
                    onToggleShowEmpty()
                },
            )
            DropdownMenuItem(
                text = {
                    Text(
                        text = YuyuStrings.t("Show Bots"),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Bot, size = 16.dp, tint = colors.ink) },
                trailingIcon = if (showBots) {
                    { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                } else null,
                onClick = {
                    mainMenuOpen = false
                    onToggleShowBots()
                },
            )
            if (hasCollapsibleSections) {
                DropdownMenuItem(
                    text = {
                        Text(
                            text = if (allCollapsed) YuyuStrings.t("Expand all") else YuyuStrings.t("Collapse all"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                    },
                    leadingIcon = {
                        YuyuIconView(
                            icon = if (allCollapsed) YuyuIcon.Expand else YuyuIcon.Shrink,
                            size = 16.dp,
                            tint = colors.ink,
                        )
                    },
                    onClick = {
                        mainMenuOpen = false
                        onToggleCollapseAll()
                    },
                )
            }

            HorizontalDivider(thickness = 0.5.dp, color = colors.line)

            DropdownMenuItem(
                text = {
                    Text(
                        text = YuyuStrings.t("Archived sessions"),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Archive, size = 16.dp, tint = colors.ink) },
                onClick = {
                    mainMenuOpen = false
                    onOpenArchived()
                },
            )
            }
        }

        // 二级「排序方式」选择菜单（懒挂载）
        if (sortMenuEverOpened || sortMenuOpen) {
            DropdownMenu(
                expanded = sortMenuOpen,
                onDismissRequest = { sortMenuOpen = false },
            ) {
                listOf(
                    HomeProjectSort.CUSTOM to YuyuStrings.t("Custom"),
                    HomeProjectSort.RECENT to YuyuStrings.t("Recent activity"),
                    HomeProjectSort.NAME to YuyuStrings.t("Name"),
                ).forEach { (option, label) ->
                    DropdownMenuItem(
                        text = {
                            Text(
                                text = label,
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.ink,
                            )
                        },
                        trailingIcon = if (sort == option) {
                            { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                        } else null,
                        onClick = {
                            sortMenuOpen = false
                            onSelectSort(option)
                        },
                    )
                }
            }
        }
    }
}

private fun sortLabel(sort: HomeProjectSort): String = when (sort) {
    HomeProjectSort.CUSTOM -> YuyuStrings.t("Custom")
    HomeProjectSort.RECENT -> YuyuStrings.t("Recent activity")
    HomeProjectSort.NAME -> YuyuStrings.t("Name")
}

// ============================================================================
// 方案 H1：桌面同款轻主机分组头与组内空态提示
// ============================================================================

/** 方案 H1：36dp 紧凑无分隔线主机分组头（系统图标 + 电脑名 + 项目数 + 紧跟名字的折叠箭头 + 右侧状态）。 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun HomeHostSectionHeader(
    group: HomeHostProjectGroup,
    isFirst: Boolean,
    collapsed: Boolean,
    regionSnapshot: RelayRegionService.Snapshot,
    relayMain: String,
    nowMs: Long,
    onToggle: () -> Unit,
    onShowOnlyHost: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val haptic = LocalHapticFeedback.current
    val yuyuHaptics = rememberYuyuHaptics()
    val hostState = group.hostState
    val visual = hostState.effectiveLinkVisual(nowMs)
    val offline = visual == HostLinkVisual.Offline
    val online = visual == HostLinkVisual.Online
    var menuOpen by remember(group.id) { mutableStateOf(false) }
    var menuEverOpened by remember(group.id) { mutableStateOf(false) }

    val foldHint = if (collapsed) {
        YuyuStrings.t("Double-tap to expand")
    } else {
        YuyuStrings.t("Double-tap to collapse")
    }

    Box(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 36.dp)
                .combinedClickable(
                    onClick = {
                        yuyuHaptics.segmentTick()
                        onToggle()
                    },
                    onLongClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        menuEverOpened = true
                        menuOpen = true
                    },
                )
                .padding(
                    start = 20.dp,
                    end = 20.dp,
                    top = if (isFirst) 2.dp else 12.dp,
                    bottom = 2.dp,
                )
                .semantics(mergeDescendants = true) {
                    stateDescription = foldHint
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // 左侧：OS 图标 + 电脑名 + 项目数 + 紧跟电脑名的折叠箭头
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                HostSystemIcon(
                    system = hostState.platform,
                    size = 13.dp,
                    tint = colors.ink2,
                    modifier = Modifier.alpha(if (offline) 0.48f else 1f),
                )
                Text(
                    text = hostState.name,
                    style = YuyuType.facts.copy(fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .alpha(if (offline) 0.48f else 1f),
                )
                Text(
                    text = group.visibleProjectCount.toString(),
                    style = YuyuType.facts.copy(fontSize = 12.5.sp).tabular,
                    color = colors.faint,
                    maxLines = 1,
                    softWrap = false,
                )
                YuyuIconView(
                    icon = if (collapsed) YuyuIcon.ChevronRight else YuyuIcon.ChevronDown,
                    size = 12.dp,
                    tint = colors.faint,
                )
            }

            // 右侧状态摘要：折叠且有待审批优先狐狸橙，其次运行中，其余显示简洁连接态
            when {
                collapsed && group.waitingCount > 0 -> {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(6.5.dp)
                                .clip(CircleShape)
                                .background(colors.att),
                        )
                        Text(
                            text = YuyuStrings.tf("%lld waiting", group.waitingCount),
                            style = YuyuType.facts.copy(fontSize = 12.5.sp, fontWeight = FontWeight.Medium).tabular,
                            color = colors.att,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }

                collapsed && group.runningCount > 0 -> {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        InlineRunDots(live = online, dotSize = 2.8.dp)
                        Text(
                            text = YuyuStrings.tf("%d running", group.runningCount),
                            style = YuyuType.facts.copy(fontSize = 12.5.sp, fontWeight = FontWeight.Medium).tabular,
                            color = colors.ink2,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }

                else -> {
                    Row(
                        modifier = Modifier.widthIn(max = 160.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        ComputerDot(hostState = hostState, size = 6.5.dp)
                        Text(
                            text = hostState.compactHeaderConnection(regionSnapshot, relayMain, nowMs),
                            style = YuyuType.facts.copy(fontSize = 12.5.sp),
                            color = if (hostState.needsYuyuUpdate) colors.warning else colors.ink3,
                            maxLines = 1,
                            softWrap = false,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }

        // 长按分组头快捷菜单（懒挂载，未长按前零 DropdownMenu 节点开销）
        if (menuEverOpened || menuOpen) {
            DropdownMenu(
                expanded = menuOpen,
                onDismissRequest = { menuOpen = false },
            ) {
                DropdownMenuItem(
                    text = {
                        Text(
                            text = if (collapsed) {
                                YuyuStrings.tf("Expand %@", hostState.name)
                            } else {
                                YuyuStrings.tf("Collapse %@", hostState.name)
                            },
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                    },
                    leadingIcon = {
                        YuyuIconView(
                            icon = if (collapsed) YuyuIcon.Expand else YuyuIcon.Shrink,
                            size = 16.dp,
                            tint = colors.ink,
                        )
                    },
                    onClick = {
                        menuOpen = false
                        onToggle()
                    },
                )
                DropdownMenuItem(
                    text = {
                        Text(
                            text = YuyuStrings.tf("Show only %@", hostState.name),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                    },
                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Filter, size = 16.dp, tint = colors.ink) },
                    onClick = {
                        menuOpen = false
                        onShowOnlyHost()
                    },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                DropdownMenuItem(
                    text = {
                        Text(
                            text = YuyuStrings.t("Computer settings"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                    },
                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Settings, size = 16.dp, tint = colors.ink) },
                    onClick = {
                        menuOpen = false
                        onOpenSettings()
                    },
                )
            }
        }
    }
}

/** 折叠态主机分组头内联三点运行指示器（30 fps 纯 Canvas 重绘，对齐 iOS `RunDots`）。 */
@Composable
private fun InlineRunDots(
    live: Boolean,
    dotSize: Dp = 2.8.dp,
) {
    val colors = Palette.colors
    val timeMsState = remember30FpsTimeMsState(active = live)
    val gap = 2.dp
    val totalWidth = dotSize * 3 + gap * 2

    Canvas(modifier = Modifier.size(width = totalWidth, height = dotSize)) {
        val phase = if (live) {
            quantizedCyclePhase(elapsedMs = timeMsState.value, periodMs = 900L, range = 3f)
        } else {
            0f
        }
        val dPx = dotSize.toPx()
        val gapPx = gap.toPx()
        val radius = dPx / 2f
        val cy = size.height / 2f
        for (i in 0 until 3) {
            val alpha = if (!live) {
                0.5f
            } else {
                val dist = abs(phase - i).let { minOf(it, 3f - it) }
                (1f - (dist / 1.1f).coerceIn(0f, 1f)) * 0.75f + 0.25f
            }
            drawCircle(
                color = if (live) colors.fox.copy(alpha = alpha) else colors.faint.copy(alpha = alpha),
                radius = radius,
                center = Offset(radius + i * (dPx + gapPx), cy),
            )
        }
    }
}

/** 关闭「显示空项目」后某台电脑（或平铺列表）下无活跃项目时的轻提示行，支持一键恢复显示。 */
@Composable
internal fun HomeHostEmptyProjectsNote(
    hiddenCount: Int,
    onShowAll: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = YuyuStrings.tf("^[%lld project](inflect: true) with no sessions", hiddenCount),
            style = YuyuType.facts.copy(fontSize = 13.5.sp),
            color = colors.ink3,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = YuyuStrings.t("Show"),
            style = YuyuType.facts.copy(fontSize = 13.5.sp, fontWeight = FontWeight.Medium),
            color = colors.primaryInk,
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .clickable(onClick = onShowAll)
                .padding(horizontal = 6.dp, vertical = 2.dp),
        )
    }
}

/** 某台在线/离线电脑下确实没有任何项目（非空项目过滤）时的轻提示行。 */
@Composable
internal fun HomeHostNoProjectsHint(
    hostState: HostUiState,
    nowMs: Long,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val online = hostState.effectiveLinkVisual(nowMs) == HostLinkVisual.Online
    Text(
        text = if (online) {
            YuyuStrings.t("No projects yet")
        } else {
            YuyuStrings.tf("%@ is offline", hostState.name)
        },
        style = YuyuType.facts.copy(fontSize = 13.5.sp),
        color = colors.faint,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 8.dp),
    )
}

// ============================================================================
// 双模式真手势垂直拖拽排序控制器与编辑态行组件
// ============================================================================

/** Minimal immutable layout slot for a visible item in a vertical reorderable list. */
internal data class VerticalDragItemSlot(
    val key: String,
    val index: Int,
    val offset: Int,
    val size: Int,
) {
    val bottom: Int get() = offset + size
    val center: Float get() = offset + size / 2f
}

/** Immutable snapshot of the list viewport and visible items used for drag-reorder math. */
internal data class VerticalDragLayoutSnapshot(
    val visibleItems: List<VerticalDragItemSlot>,
    val viewportStartOffset: Int,
    val viewportEndOffset: Int,
)

private fun LazyListLayoutInfo.toVerticalDragLayoutSnapshot(): VerticalDragLayoutSnapshot =
    VerticalDragLayoutSnapshot(
        visibleItems = visibleItemsInfo.mapNotNull { info ->
            val key = info.key as? String ?: return@mapNotNull null
            VerticalDragItemSlot(
                key = key,
                index = info.index,
                offset = info.offset,
                size = info.size,
            )
        },
        viewportStartOffset = viewportStartOffset,
        viewportEndOffset = viewportEndOffset,
    )

/**
 * Group-isolated vertical drag-to-reorder state machine for [LazyColumn]:
 * - Supports live in-place reordering within isolated groups (per-host pinned/unpinned buckets or
 *   flat cross-host project lists) inside a single [LazyColumn].
 * - Maintains a local [workingOrder] during the gesture and commits once on release to avoid
 *   mid-drag RPC churn.
 * - Waits for Compose layout to reflect a swap before evaluating further swaps so downward and
 *   upward drags never reverse themselves against stale pre-recomposition [LazyListLayoutInfo].
 * - Supports edge auto-scroll with visual offset compensation near the top and bottom viewport edges.
 */
@Stable
internal class VerticalDragReorderState internal constructor(
    private val layoutSnapshot: () -> VerticalDragLayoutSnapshot,
    private val pinViewport: () -> Unit,
    private val onStartHaptic: () -> Unit,
    private val onSwapHaptic: () -> Unit,
) {
    constructor(
        listState: LazyListState,
        haptics: YuyuHaptics,
    ) : this(
        layoutSnapshot = { listState.layoutInfo.toVerticalDragLayoutSnapshot() },
        pinViewport = {
            listState.requestScrollToItem(
                listState.firstVisibleItemIndex,
                listState.firstVisibleItemScrollOffset,
            )
        },
        onStartHaptic = { haptics.threshold() },
        onSwapHaptic = { haptics.segmentTick() },
    )

    /** Currently dragged group identifier (restricts swaps strictly within the group). */
    var activeGroupKey by mutableStateOf<String?>(null)
        private set

    /** Currently dragged LazyColumn item key. */
    var draggingItemKey by mutableStateOf<String?>(null)
        private set

    /** Live visual key order for the active group during an ongoing drag. */
    var workingOrder by mutableStateOf<List<String>?>(null)
        private set

    /** Current vertical translation offset (px) of the dragged row. */
    var dragOffsetY by mutableFloatStateOf(0f)
        private set

    /** Viewport edge auto-scroll velocity (px/frame; negative scrolls up, positive scrolls down). */
    var overscrollVelocity by mutableFloatStateOf(0f)
        private set

    private var initialOrder: List<String> = emptyList()
    private var commitCallback: ((fromIndex: Int, toIndex: Int, initial: List<String>, final: List<String>) -> Unit)? = null
    private var awaitingLayoutSync: Boolean = false
    private var pendingLayoutOffsetShift: Float = 0f

    /** Reorders [items] according to [workingOrder] when [groupKey] is active; returns [items] otherwise. */
    fun <T> orderedForGroup(
        groupKey: String,
        items: List<T>,
        itemKeyOf: (T) -> String,
    ): List<T> {
        if (activeGroupKey != groupKey) return items
        val live = workingOrder ?: return items
        val map = items.associateBy(itemKeyOf)
        val reordered = ArrayList<T>(items.size)
        for (key in live) {
            map[key]?.let { reordered.add(it) }
        }
        // Fallback: append any items that arrived mid-drag so nothing disappears.
        if (reordered.size < items.size) {
            val present = live.toHashSet()
            for (item in items) {
                if (itemKeyOf(item) !in present) reordered.add(item)
            }
        }
        return reordered
    }

    /** Starts a vertical drag-to-reorder gesture for [itemKey] within [groupKey]. */
    fun startDrag(
        groupKey: String,
        itemKey: String,
        groupItemKeys: List<String>,
        onCommit: (fromIndex: Int, toIndex: Int, initial: List<String>, final: List<String>) -> Unit,
    ) {
        if (groupItemKeys.size <= 1 || itemKey !in groupItemKeys) return
        activeGroupKey = groupKey
        draggingItemKey = itemKey
        initialOrder = groupItemKeys
        workingOrder = groupItemKeys
        dragOffsetY = 0f
        overscrollVelocity = 0f
        awaitingLayoutSync = false
        pendingLayoutOffsetShift = 0f
        commitCallback = onCommit
        onStartHaptic()
    }

    /** Applies a pointer vertical drag delta and checks for neighbor midpoint crossing. */
    fun onDragDelta(deltaY: Float, edgeThresholdPx: Float) {
        if (draggingItemKey == null) return
        dragOffsetY += deltaY
        checkSwapAndOverscroll(edgeThresholdPx)
    }

    /** Compensates visual offset after edge auto-scroll consumes [consumedY] px and re-checks swaps. */
    fun onAutoScrolled(consumedY: Float, edgeThresholdPx: Float) {
        if (draggingItemKey == null || consumedY == 0f) return
        dragOffsetY += consumedY
        checkSwapAndOverscroll(edgeThresholdPx)
    }

    /** Re-evaluates pending swaps after Compose finishes laying out a prior swap. */
    fun onFrame(edgeThresholdPx: Float) {
        if (draggingItemKey == null || !awaitingLayoutSync) return
        checkSwapAndOverscroll(edgeThresholdPx)
    }

    /** Ends the active drag session and invokes the commit callback when the item moved. */
    fun endDrag(cancelled: Boolean = false) {
        val draggedKey = draggingItemKey
        val finalList = workingOrder
        val startList = initialOrder
        val commit = commitCallback

        activeGroupKey = null
        draggingItemKey = null
        workingOrder = null
        dragOffsetY = 0f
        overscrollVelocity = 0f
        awaitingLayoutSync = false
        pendingLayoutOffsetShift = 0f
        initialOrder = emptyList()
        commitCallback = null

        if (!cancelled && draggedKey != null && finalList != null && commit != null) {
            val fromIndex = startList.indexOf(draggedKey)
            val toIndex = finalList.indexOf(draggedKey)
            if (fromIndex >= 0 && toIndex >= 0 && fromIndex != toIndex) {
                commit(fromIndex, toIndex, startList, finalList)
            }
        }
    }

    private fun checkSwapAndOverscroll(edgeThresholdPx: Float) {
        val draggedKey = draggingItemKey ?: return
        val order = workingOrder ?: return
        val snapshot = layoutSnapshot()
        val visible = snapshot.visibleItems
        val currentInfo = visible.firstOrNull { it.key == draggedKey }
        if (currentInfo == null) {
            overscrollVelocity = 0f
            return
        }
        val currentIdx = order.indexOf(draggedKey)
        if (currentIdx < 0) return

        val layoutSynced = isLayoutSyncedWithOrder(visible, order)
        if (awaitingLayoutSync) {
            if (!layoutSynced) {
                // Layout still reflects pre-swap slot offsets; keep edge overscroll accurate with
                // the projected post-swap top and wait for Compose to finish laying out the swap.
                val projectedTop = currentInfo.offset + pendingLayoutOffsetShift + dragOffsetY
                updateOverscrollVelocity(
                    draggedTop = projectedTop,
                    draggedBottom = projectedTop + currentInfo.size,
                    viewportStart = snapshot.viewportStartOffset.toFloat(),
                    viewportEnd = snapshot.viewportEndOffset.toFloat(),
                    edgeThresholdPx = edgeThresholdPx,
                )
                return
            }
            awaitingLayoutSync = false
            pendingLayoutOffsetShift = 0f
        } else if (!layoutSynced) {
            return
        }

        val draggedTop = currentInfo.offset + dragOffsetY
        val draggedBottom = draggedTop + currentInfo.size
        val draggedCenter = draggedTop + currentInfo.size / 2f

        // Evaluate at most one swap direction against the current layout pass; checking the
        // opposite direction immediately against stale pre-recomposition offsets would undo a
        // downward swap on the spot.
        val swappedDown = if (currentIdx < order.lastIndex) {
            val nextKey = order[currentIdx + 1]
            val nextInfo = visible.firstOrNull { it.key == nextKey }
            if (nextInfo != null && nextInfo.index > currentInfo.index && draggedCenter > nextInfo.center) {
                val layoutShift = (nextInfo.bottom - currentInfo.bottom).toFloat()
                swapInWorkingOrder(
                    from = currentIdx,
                    to = currentIdx + 1,
                    layoutShift = layoutShift,
                )
                true
            } else {
                false
            }
        } else {
            false
        }

        if (!swappedDown && currentIdx > 0) {
            val prevKey = order[currentIdx - 1]
            val prevInfo = visible.firstOrNull { it.key == prevKey }
            if (prevInfo != null && prevInfo.index < currentInfo.index && draggedCenter < prevInfo.center) {
                val layoutShift = -(currentInfo.offset - prevInfo.offset).toFloat()
                swapInWorkingOrder(
                    from = currentIdx,
                    to = currentIdx - 1,
                    layoutShift = layoutShift,
                )
            }
        }

        updateOverscrollVelocity(
            draggedTop = draggedTop,
            draggedBottom = draggedBottom,
            viewportStart = snapshot.viewportStartOffset.toFloat(),
            viewportEnd = snapshot.viewportEndOffset.toFloat(),
            edgeThresholdPx = edgeThresholdPx,
        )
    }

    private fun isLayoutSyncedWithOrder(
        visible: List<VerticalDragItemSlot>,
        order: List<String>,
    ): Boolean {
        val rankByKey = HashMap<String, Int>(order.size * 2)
        order.forEachIndexed { idx, key -> rankByKey[key] = idx }
        val orderedVisible = if (isSortedByIndex(visible)) visible else visible.sortedBy { it.index }
        var previousRank = -1
        for (slot in orderedVisible) {
            val rank = rankByKey[slot.key] ?: continue
            if (rank <= previousRank) return false
            previousRank = rank
        }
        return true
    }

    private fun isSortedByIndex(slots: List<VerticalDragItemSlot>): Boolean {
        for (i in 1 until slots.size) {
            if (slots[i].index < slots[i - 1].index) return false
        }
        return true
    }

    private fun updateOverscrollVelocity(
        draggedTop: Float,
        draggedBottom: Float,
        viewportStart: Float,
        viewportEnd: Float,
        edgeThresholdPx: Float,
    ) {
        if (edgeThresholdPx <= 0f) {
            overscrollVelocity = 0f
            return
        }
        overscrollVelocity = when {
            draggedTop < viewportStart + edgeThresholdPx -> {
                val ratio = ((viewportStart + edgeThresholdPx - draggedTop) / edgeThresholdPx).coerceIn(0f, 1f)
                -ratio * 18f
            }
            draggedBottom > viewportEnd - edgeThresholdPx -> {
                val ratio = ((draggedBottom - (viewportEnd - edgeThresholdPx)) / edgeThresholdPx).coerceIn(0f, 1f)
                ratio * 18f
            }
            else -> 0f
        }
    }

    private fun swapInWorkingOrder(from: Int, to: Int, layoutShift: Float) {
        val current = workingOrder ?: return
        if (from !in current.indices || to !in current.indices || from == to) return
        val next = current.toMutableList()
        val moved = next.removeAt(from)
        next.add(to, moved)
        workingOrder = next
        dragOffsetY -= layoutShift
        awaitingLayoutSync = true
        pendingLayoutOffsetShift = layoutShift
        // Pin first visible item anchor so swapping row 0 does not jump LazyColumn's scroll position.
        pinViewport()
        onSwapHaptic()
    }
}

/** Creates and drives [VerticalDragReorderState]'s per-frame layout sync and edge auto-scroll loop. */
@Composable
internal fun rememberVerticalDragReorderState(
    listState: LazyListState,
): VerticalDragReorderState {
    val haptics = rememberYuyuHaptics()
    val density = LocalDensity.current
    val edgeThresholdPx = remember(density) { with(density) { 68.dp.toPx() } }
    val state = remember(listState, haptics) { VerticalDragReorderState(listState, haptics) }

    LaunchedEffect(state.draggingItemKey) {
        if (state.draggingItemKey == null) return@LaunchedEffect
        while (state.draggingItemKey != null) {
            withFrameNanos { }
            state.onFrame(edgeThresholdPx)
            val speed = state.overscrollVelocity
            if (speed != 0f) {
                val consumed = listState.scrollBy(speed)
                if (consumed != 0f) {
                    state.onAutoScrolled(consumed, edgeThresholdPx)
                }
            }
        }
    }
    return state
}

/**
 * Visual lift & direct in-place hold-and-drag reorder container for Home project rows.
 *
 * - Tap opens/toggles the row.
 * - Moving before the long-press timeout yields to `LazyColumn` scrolling and `SwipeRevealRow`.
 * - Holding without moving past drag threshold opens [onLongPressMenu].
 * - Holding and dragging vertically when [dragEnabled] is true lifts the row and swaps slots live
 *   within [groupKey] via [reorderState], committing on release.
 */
internal fun Modifier.inPlaceHoldDragProject(
    itemKey: String,
    groupKey: String,
    groupItemKeys: List<String>,
    dragEnabled: Boolean,
    reorderState: VerticalDragReorderState,
    onTap: () -> Unit,
    onLongPressMenu: () -> Unit,
    onCommit: (fromIndex: Int, toIndex: Int, initial: List<String>, final: List<String>) -> Unit,
    onAccessibilityStep: ((delta: Int) -> Unit)? = null,
): Modifier = composed {
    val colors = Palette.colors
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val edgeThresholdPx = remember(density) { with(density) { 68.dp.toPx() } }
    val latestGroupKey by rememberUpdatedState(groupKey)
    val latestGroupKeys by rememberUpdatedState(groupItemKeys)
    val latestDragEnabled by rememberUpdatedState(dragEnabled)
    val latestOnTap by rememberUpdatedState(onTap)
    val latestOnLongPressMenu by rememberUpdatedState(onLongPressMenu)
    val latestOnCommit by rememberUpdatedState(onCommit)
    val isDragging = reorderState.draggingItemKey == itemKey
    val shape = RoundedCornerShape(12.dp)

    val a11yModifier = if (dragEnabled && onAccessibilityStep != null && groupItemKeys.size > 1) {
        val currentIdx = groupItemKeys.indexOf(itemKey)
        val actions = buildList {
            if (currentIdx > 0) {
                add(CustomAccessibilityAction(YuyuStrings.t("Move up")) { onAccessibilityStep(-1); true })
            }
            if (currentIdx in 0 until groupItemKeys.lastIndex) {
                add(CustomAccessibilityAction(YuyuStrings.t("Move down")) { onAccessibilityStep(1); true })
            }
        }
        Modifier.semantics { customActions = actions }
    } else {
        Modifier
    }

    this
        .zIndex(if (isDragging) 10f else 0f)
        .pointerInput(itemKey) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val touchSlop = viewConfiguration.touchSlop
                var releasedBeforeLongPress = false
                var movedBeforeLongPress = false

                withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) {
                            releasedBeforeLongPress = true
                            if (!change.isConsumed) {
                                change.consume()
                            }
                            break
                        }
                        val dx = abs(change.position.x - down.position.x)
                        val dy = abs(change.position.y - down.position.y)
                        if (dx > touchSlop || dy > touchSlop) {
                            movedBeforeLongPress = true
                            break
                        }
                    }
                }

                if (releasedBeforeLongPress) {
                    latestOnTap()
                    return@awaitEachGesture
                }
                if (movedBeforeLongPress) {
                    return@awaitEachGesture
                }

                // Long-press threshold reached while held stationary.
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                val canDragNow = latestDragEnabled && latestGroupKeys.size > 1
                if (!canDragNow) {
                    latestOnLongPressMenu()
                    return@awaitEachGesture
                }

                var dragStarted = false
                var accumDy = 0f
                val dragTriggerSlop = touchSlop * 0.7f
                try {
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) {
                            if (dragStarted) {
                                reorderState.endDrag(cancelled = false)
                            } else {
                                latestOnLongPressMenu()
                            }
                            break
                        }
                        val dy = change.position.y - change.previousPosition.y
                        if (!dragStarted) {
                            accumDy += dy
                            if (abs(change.position.y - down.position.y) > dragTriggerSlop) {
                                dragStarted = true
                                change.consume()
                                reorderState.startDrag(
                                    groupKey = latestGroupKey,
                                    itemKey = itemKey,
                                    groupItemKeys = latestGroupKeys,
                                    onCommit = latestOnCommit,
                                )
                                reorderState.onDragDelta(accumDy, edgeThresholdPx)
                            }
                        } else {
                            change.consume()
                            reorderState.onDragDelta(dy, edgeThresholdPx)
                        }
                    }
                } finally {
                    if (dragStarted && reorderState.draggingItemKey == itemKey) {
                        reorderState.endDrag(cancelled = true)
                    }
                }
            }
        }
        .graphicsLayer {
            if (isDragging) {
                translationY = reorderState.dragOffsetY
                scaleX = 1.015f
                scaleY = 1.015f
            }
        }
        .then(
            if (isDragging) {
                Modifier
                    .padding(horizontal = 8.dp)
                    .yuyuShadow(
                        elevation = 8.dp,
                        shape = shape,
                        ambientAlphaLight = 0.08f,
                        spotAlphaLight = 0.16f,
                        ambientAlphaDark = 0.30f,
                        spotAlphaDark = 0.50f,
                    )
                    .clip(shape)
                    .background(colors.card)
                    .border(0.5.dp, colors.control.copy(alpha = 0.35f), shape)
            } else {
                Modifier
            },
        )
        .then(a11yModifier)
}
