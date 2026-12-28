package com.anzhiyu.yuyucode.android.ui.artifacts
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarOverlayPadding
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarScrollReporter
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.quantizedCyclePhase
import com.anzhiyu.yuyucode.android.ui.common.remember30FpsTimeMsState
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.common.rememberLazyListScrolledState
import com.anzhiyu.yuyucode.kit.client.artifactComments
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.deleteArtifact
import com.anzhiyu.yuyucode.kit.client.openSharedLink
import com.anzhiyu.yuyucode.kit.client.publishes
import com.anzhiyu.yuyucode.kit.client.renameArtifact
import com.anzhiyu.yuyucode.kit.client.sharingStatus
import com.anzhiyu.yuyucode.kit.client.undeleteArtifact
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.ArtifactEvent
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.ArtifactSummary
import com.anzhiyu.yuyucode.kit.model.Artifacts
import com.anzhiyu.yuyucode.kit.model.PublishedArtifact
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharingStatus
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

// ============================================================================
// Artifact 视觉语义色与辅助格式化工具（同包内供 ArtifactViewerScreen 复用）
// ============================================================================

/** Artifact 分类的语义配色（与桌面端及 iOS 端 ArtifactKinds.swift 1:1 保持一致）。 */
internal data class ArtifactKindPalette(
    val color: Color,
    val tint: Color,
    val glowPrimary: Color,
    val glowSecondary: Color,
    val tileIcon: YuyuIcon,
    val symbolIcon: YuyuIcon,
)

@Composable
internal fun artifactKindPalette(kind: ArtifactKind): ArtifactKindPalette {
    val isDark = Palette.colors.isDark
    val glowWeb = Color(0xFF6CC0D2)
    val glowCanvas = Color(0xFFA88BEB)
    val glowDocument = Color(0xFF7FA9F2)
    val glowSlides = Color(0xFFF2A066)
    val glowSheet = Color(0xFF4CC38A)
    return when (kind) {
        ArtifactKind.WEB -> ArtifactKindPalette(
            color = if (isDark) Color(0xFF6CC0D2) else Color(0xFF2D6E7E),
            tint = if (isDark) Color(0xFF1E3236) else Color(0xFFE6F2F4),
            glowPrimary = glowWeb,
            glowSecondary = glowDocument,
            tileIcon = YuyuIcon.Globe,
            symbolIcon = YuyuIcon.Browser,
        )
        ArtifactKind.CANVAS -> ArtifactKindPalette(
            color = if (isDark) Color(0xFFA88BEB) else Color(0xFF7653C9),
            tint = if (isDark) Color(0xFF2B2540) else Color(0xFFF1EDFB),
            glowPrimary = glowCanvas,
            glowSecondary = glowDocument,
            tileIcon = YuyuIcon.Paint,
            symbolIcon = YuyuIcon.Shapes,
        )
        ArtifactKind.DOCUMENT -> ArtifactKindPalette(
            color = if (isDark) Color(0xFF7FA9F2) else Color(0xFF2F6BD1),
            tint = if (isDark) Color(0xFF1F2A3D) else Color(0xFFE8F0FC),
            glowPrimary = glowDocument,
            glowSecondary = glowWeb,
            tileIcon = YuyuIcon.File,
            symbolIcon = YuyuIcon.Doc,
        )
        ArtifactKind.SLIDES -> ArtifactKindPalette(
            color = if (isDark) Color(0xFFF2A066) else Color(0xFFC65A14),
            tint = if (isDark) Color(0xFF3A271B) else Color(0xFFFCEFE5),
            glowPrimary = glowSlides,
            glowSecondary = glowCanvas,
            tileIcon = YuyuIcon.Slides,
            symbolIcon = YuyuIcon.Slides,
        )
        ArtifactKind.SHEET -> ArtifactKindPalette(
            color = if (isDark) Color(0xFF4CC38A) else Color(0xFF1E7E4E),
            tint = if (isDark) Color(0xFF1A3327) else Color(0xFFE6F6EE),
            glowPrimary = glowSheet,
            glowSecondary = glowWeb,
            tileIcon = YuyuIcon.Table,
            symbolIcon = YuyuIcon.Table,
        )
        ArtifactKind.DIAGRAM -> ArtifactKindPalette(
            color = if (isDark) Color(0xFFEF93B8) else Color(0xFFA8386B),
            tint = if (isDark) Color(0xFF38232D) else Color(0xFFF6E9EF),
            glowPrimary = Color(0xFFEF93B8),
            glowSecondary = glowCanvas,
            tileIcon = YuyuIcon.Flowchart,
            symbolIcon = YuyuIcon.Flowchart,
        )
        ArtifactKind.UNKNOWN -> ArtifactKindPalette(
            color = Palette.colors.ink2,
            tint = Palette.colors.subtle,
            glowPrimary = Palette.colors.ink3,
            glowSecondary = Palette.colors.line,
            tileIcon = YuyuIcon.Artifacts,
            symbolIcon = YuyuIcon.Artifacts,
        )
    }
}

internal fun artifactKindShortName(kind: ArtifactKind): String = when (kind) {
    ArtifactKind.WEB -> YuyuStrings.t("Page")
    ArtifactKind.CANVAS -> YuyuStrings.t("Canvas")
    ArtifactKind.DOCUMENT -> YuyuStrings.t("Document")
    ArtifactKind.SLIDES -> YuyuStrings.t("Slides")
    ArtifactKind.SHEET -> YuyuStrings.t("Sheet")
    ArtifactKind.DIAGRAM -> YuyuStrings.t("Diagram")
    ArtifactKind.UNKNOWN -> YuyuStrings.t("Artifact")
}

internal fun artifactKindPluralName(kind: ArtifactKind): String = when (kind) {
    ArtifactKind.WEB -> YuyuStrings.t("Pages")
    ArtifactKind.CANVAS -> YuyuStrings.t("Canvases")
    ArtifactKind.DOCUMENT -> YuyuStrings.t("Documents")
    ArtifactKind.SLIDES -> YuyuStrings.t("Slides")
    ArtifactKind.SHEET -> YuyuStrings.t("Sheets")
    ArtifactKind.DIAGRAM -> YuyuStrings.t("Diagrams")
    ArtifactKind.UNKNOWN -> YuyuStrings.t("Artifacts")
}

internal fun artifactHostProjectName(host: HostModel, projectPath: String, scratch: Boolean): String {
    if (scratch || projectPath.isBlank()) return YuyuStrings.t("No project")
    val matched = host.state.value.projects.firstOrNull { it.path == projectPath }
    if (matched != null && matched.name.isNotBlank()) return matched.name
    return projectPath.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifBlank { projectPath }
}

internal fun artifactHostAgentName(host: HostModel, agentId: String?): String {
    if (agentId.isNullOrBlank()) return YuyuStrings.t("Agent")
    return host.state.value.agents.firstOrNull { it.id == agentId }?.name
        ?: agentId.substringBefore("~").replaceFirstChar { it.uppercase() }
}

private val ARTIFACT_TIME_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("HH:mm", Locale.US)
private val ARTIFACT_SAME_YEAR_ZH_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("M月d日", Locale.SIMPLIFIED_CHINESE)
private val ARTIFACT_SAME_YEAR_EN_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("MMM d", Locale.US)
private val ARTIFACT_OTHER_YEAR_ZH_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyy/M/d", Locale.SIMPLIFIED_CHINESE)
private val ARTIFACT_OTHER_YEAR_EN_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)
private val ARTIFACT_MONTH_ZH_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("M月", Locale.SIMPLIFIED_CHINESE)
private val ARTIFACT_MONTH_EN_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("MMMM", Locale.US)
private val ARTIFACT_YEAR_MONTH_ZH_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyy年M月", Locale.SIMPLIFIED_CHINESE)
private val ARTIFACT_YEAR_MONTH_EN_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("MMM yyyy", Locale.US)

/** 紧凑格式化 Artifact 更新时间（当天显示 HH:mm，昨天显示 Yesterday，今年显示月日，跨年含年份）。 */
internal fun formatArtifactShortTime(epochMs: Double): String {
    if (epochMs <= 0.0) return ""
    val zone = ZoneId.systemDefault()
    val nowDate = LocalDate.now(zone)
    val target = Instant.ofEpochMilli(epochMs.toLong()).atZone(zone)
    val targetDate = target.toLocalDate()
    if (targetDate == nowDate) {
        return target.format(ARTIFACT_TIME_FORMATTER)
    }
    if (targetDate == nowDate.minusDays(1)) {
        return YuyuStrings.t("Yesterday")
    }
    val isZh = YuyuStrings.isChinese()
    val formatter = if (targetDate.year == nowDate.year) {
        if (isZh) ARTIFACT_SAME_YEAR_ZH_FORMATTER else ARTIFACT_SAME_YEAR_EN_FORMATTER
    } else {
        if (isZh) ARTIFACT_OTHER_YEAR_ZH_FORMATTER else ARTIFACT_OTHER_YEAR_EN_FORMATTER
    }
    return target.format(formatter)
}

/** 按日期分组时的自然日标题。 */
private fun formatArtifactDateGroup(epochMs: Double): String {
    if (epochMs <= 0.0) return YuyuStrings.t("Earlier")
    val zone = ZoneId.systemDefault()
    val nowDate = LocalDate.now(zone)
    val target = Instant.ofEpochMilli(epochMs.toLong()).atZone(zone)
    val targetDate = target.toLocalDate()
    val sameYear = targetDate.year == nowDate.year
    val dayDiff = ChronoUnit.DAYS.between(targetDate, nowDate)
    return when {
        sameYear && dayDiff == 0L -> YuyuStrings.t("Today")
        sameYear && dayDiff == 1L -> YuyuStrings.t("Yesterday")
        sameYear && dayDiff in 2L..6L -> YuyuStrings.t("This week")
        sameYear && targetDate.month == nowDate.month -> YuyuStrings.t("This month")
        else -> {
            val isZh = YuyuStrings.isChinese()
            val formatter = if (sameYear) {
                if (isZh) ARTIFACT_MONTH_ZH_FORMATTER else ARTIFACT_MONTH_EN_FORMATTER
            } else {
                if (isZh) ARTIFACT_YEAR_MONTH_ZH_FORMATTER else ARTIFACT_YEAR_MONTH_EN_FORMATTER
            }
            target.format(formatter)
        }
    }
}

// ============================================================================
// 画廊筛选、排序与分组枚举
// ============================================================================

private enum class ArtifactTabFilter {
    ALL,
    PAGES,
    DOCUMENTS,
    SLIDES,
    SHEETS,
    DIAGRAMS,
    CANVASES,
}

private enum class ArtifactSortMode {
    RECENTLY_OPENED,
    RECENTLY_UPDATED,
    NAME,
}

private enum class ArtifactGroupMode {
    FLAT,
    PROJECT,
}

/** Single artifact entry rendered in the gallery. */
private data class GalleryArtifactItem(
    val host: HostModel,
    val artifact: ArtifactSummary,
    val published: PublishedArtifact? = null,
    val openComments: Int = 0,
) {
    val key: String get() = "${host.id}/${artifact.id}"
    val access: ShareAccess? get() = published?.openTo
}

/** 单台主机在画廊中的拉取快照。 */
private data class HostArtifactsBucket(
    val live: List<ArtifactSummary> = emptyList(),
    val deleted: List<ArtifactSummary> = emptyList(),
    val sharing: SharingStatus? = null,
    val commentCounts: Map<String, Int> = emptyMap(),
    val loaded: Boolean = false,
    val error: String? = null,
)

// ============================================================================
// 1. ArtifactsTabScreen：全主机 Artifacts 画廊主 Tab
// ============================================================================

/**
 * Artifacts 主画廊页面（1:1 复刻 iOS ArtifactsView + ArtifactCard + RecentlyDeletedView）。
 * 聚合当前筛选范围下所有在线主机的 Artifacts，支持分类胶囊、废纸篓管理、排序与分组切换、
 * 两列语义色带卡片、加载光带骨架、长按菜单操作与空状态快捷提问入口。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArtifactsTabScreen(
    app: AppModel,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _langGuard = langVersion
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current

    val scopedHosts = remember(ui.hosts, ui.hostFilter) {
        val chosen = ui.hostFilter?.let { id -> ui.hosts.firstOrNull { it.id == id } }
        if (chosen != null) listOf(chosen) else ui.hosts
    }
    // 采集各主机连接状态以便连接变更时重新拉取
    val hostStates = scopedHosts.map { it to it.state.collectAsState().value }
    val hostStateById = remember(hostStates) { hostStates.associate { (h, st) -> h.id to st } }
    val onlineHosts = hostStates.filter { it.second.linkVisual == com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual.Online }.map { it.first }
    val offlineHosts = hostStates.filter { it.second.linkVisual != com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual.Online }.map { it.first }
    val onlineKey = onlineHosts.joinToString(",") { it.id }

    val buckets = remember { mutableStateMapOf<String, HostArtifactsBucket>() }
    var refreshing by remember { mutableStateOf(false) }
    var refreshTick by remember { mutableIntStateOf(0) }
    var openHistoryVersion by remember { mutableIntStateOf(0) }

    var activeFilter by remember { mutableStateOf(ArtifactTabFilter.ALL) }
    var sortMode by remember { mutableStateOf(ArtifactSortMode.RECENTLY_OPENED) }
    var groupMode by remember { mutableStateOf(ArtifactGroupMode.FLAT) }
    var showRecentlyDeleted by remember { mutableStateOf(false) }
    var selecting by remember { mutableStateOf(false) }
    var selectedKeys by remember { mutableStateOf(emptySet<String>()) }
    var confirmMultiDelete by remember { mutableStateOf(false) }
    var deletingBatch by remember { mutableStateOf(false) }
    var exportingKey by remember { mutableStateOf<String?>(null) }
    var searchOpen by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var selectedAgents by remember { mutableStateOf(emptySet<String>()) }
    var selectedProjects by remember { mutableStateOf(emptySet<String>()) }

    var showSortSheet by remember { mutableStateOf(false) }
    var showFilterSheet by remember { mutableStateOf(false) }
    var actionTarget by remember { mutableStateOf<GalleryArtifactItem?>(null) }
    var renameTarget by remember { mutableStateOf<GalleryArtifactItem?>(null) }
    var renameDraft by remember { mutableStateOf("") }
    var permanentDeleteTarget by remember { mutableStateOf<GalleryArtifactItem?>(null) }

    BackHandler(enabled = selecting || showRecentlyDeleted) {
        if (selecting) {
            selecting = false
            selectedKeys = emptySet()
        } else if (showRecentlyDeleted) {
            showRecentlyDeleted = false
        }
    }

    suspend fun loadHost(host: HostModel) {
        try {
            val (liveList, deletedList, sharing) = coroutineScope {
                val liveDeferred = async { host.client.artifacts(deleted = false) }
                val deletedDeferred = async { runCatching { host.client.artifacts(deleted = true) }.getOrDefault(emptyList()) }
                val sharingDeferred = async {
                    runCatching {
                        if (host.client.publishes()) host.client.sharingStatus() else null
                    }.getOrNull()
                }
                Triple(liveDeferred.await(), deletedDeferred.await(), sharingDeferred.await())
            }
            val prevCounts = buckets[host.id]?.commentCounts.orEmpty()
            buckets[host.id] = HostArtifactsBucket(
                live = liveList,
                deleted = deletedList,
                sharing = sharing,
                commentCounts = prevCounts,
                loaded = true,
                error = null,
            )
            // 后台并发轻量补充前 24 条活跃 Artifact 的未解决评论数角标，不阻塞画廊首屏呈现
            scope.launch {
                val counts = LinkedHashMap<String, Int>(prevCounts)
                coroutineScope {
                    liveList.take(24).map { summary ->
                        async {
                            val threads = runCatching { host.client.artifactComments(summary.id) }.getOrNull()
                            if (threads != null) {
                                summary.id to threads.count { !it.isResolved }
                            } else {
                                null
                            }
                        }
                    }.awaitAll().filterNotNull().forEach { (id, count) ->
                        counts[id] = count
                    }
                }
                buckets[host.id]?.let { cur ->
                    buckets[host.id] = cur.copy(commentCounts = counts)
                }
            }
        } catch (e: Throwable) {
            val prev = buckets[host.id] ?: HostArtifactsBucket()
            buckets[host.id] = prev.copy(loaded = true, error = e.message ?: YuyuStrings.t("Failed to load"))
        }
    }

    // 并发加载所有在线主机列表，并订阅实时变更事件
    LaunchedEffect(onlineKey, refreshTick) {
        if (onlineHosts.isEmpty()) {
            refreshing = false
            return@LaunchedEffect
        }
        coroutineScope {
            onlineHosts.map { host -> async { loadHost(host) } }.awaitAll()
        }
        refreshing = false
        // 持续监听各主机推送的 Artifact 与分享变更事件
        coroutineScope {
            for (host in onlineHosts) {
                launch {
                    host.channel.events.collect { raw ->
                        val type = raw.payload.str("type") ?: raw.name
                        if (type == "sharing.changed") {
                            val statusEl = (raw.payload as? kotlinx.serialization.json.JsonObject)?.get("status")
                            val parsed = statusEl?.let {
                                runCatching { YuyuJson.decodeFromJsonElement(SharingStatus.serializer(), it) }.getOrNull()
                            }
                            if (parsed != null) {
                                buckets[host.id]?.let { cur -> buckets[host.id] = cur.copy(sharing = parsed) }
                            }
                        } else {
                            when (val ev = ArtifactEvent.fromJson(raw.payload)) {
                                is ArtifactEvent.Changed, is ArtifactEvent.Version -> loadHost(host)
                                is ArtifactEvent.Comments -> {
                                    val threads = runCatching { host.client.artifactComments(ev.id) }.getOrNull()
                                    if (threads != null) {
                                        buckets[host.id]?.let { cur ->
                                            val updated = cur.commentCounts.toMutableMap()
                                            updated[ev.id] = threads.count { !it.isResolved }
                                            buckets[host.id] = cur.copy(commentCounts = updated)
                                        }
                                    }
                                }
                                else -> Unit
                            }
                        }
                    }
                }
            }
        }
    }

    val isLoadingInitial = onlineHosts.isNotEmpty() && onlineHosts.any { buckets[it.id]?.loaded != true }

    val allLiveItems = scopedHosts.flatMap { host ->
        val bucket = buckets[host.id] ?: return@flatMap emptyList()
        bucket.live.map { art ->
            GalleryArtifactItem(
                host = host,
                artifact = art,
                published = bucket.sharing?.page(art.id),
                openComments = bucket.commentCounts[art.id] ?: 0,
            )
        }
    }
    val allTrashItems = scopedHosts.flatMap { host ->
        val bucket = buckets[host.id] ?: return@flatMap emptyList()
        bucket.deleted.map { art ->
            GalleryArtifactItem(host = host, artifact = art, published = null, openComments = 0)
        }
    }

    val openTimestamps = remember(openHistoryVersion) { ArtifactOpenHistory.snapshot(context) }

    fun openArtifactItem(item: GalleryArtifactItem, initialSheet: String? = null) {
        ArtifactOpenHistory.recordOpened(context, item.host.id, item.artifact.id)
        openHistoryVersion++
        onNavigate(AppRoute.Artifact(item.host.id, item.artifact.id, initialSheet = initialSheet))
    }

    fun toggleSelection(key: String) {
        selectedKeys = if (key in selectedKeys) selectedKeys - key else selectedKeys + key
    }

    fun triggerExport(item: GalleryArtifactItem, format: ArtifactExportFormat) {
        if (exportingKey != null) return
        exportingKey = item.key
        scope.launch {
            exportAndShareArtifact(
                context = context,
                host = item.host,
                artifactId = item.artifact.id,
                title = item.artifact.title,
                version = item.artifact.version,
                kind = item.artifact.kind,
                format = format,
            ).onFailure { err ->
                app.showToast(err.message ?: YuyuStrings.t("Failed"))
            }
            exportingKey = null
        }
    }

    val activeSourceItems = if (showRecentlyDeleted) allTrashItems else allLiveItems

    val filteredItems = remember(
        activeSourceItems,
        showRecentlyDeleted,
        activeFilter,
        sortMode,
        openTimestamps,
        searchQuery,
        selectedAgents,
        selectedProjects,
    ) {
        val q = searchQuery.trim().lowercase()
        val filtered = activeSourceItems.filter { item ->
            if (!showRecentlyDeleted) {
                val kindOk = when (activeFilter) {
                    ArtifactTabFilter.ALL -> true
                    ArtifactTabFilter.PAGES -> item.artifact.kind == ArtifactKind.WEB
                    ArtifactTabFilter.DOCUMENTS -> item.artifact.kind == ArtifactKind.DOCUMENT
                    ArtifactTabFilter.SLIDES -> item.artifact.kind == ArtifactKind.SLIDES
                    ArtifactTabFilter.SHEETS -> item.artifact.kind == ArtifactKind.SHEET
                    ArtifactTabFilter.DIAGRAMS -> item.artifact.kind == ArtifactKind.DIAGRAM
                    ArtifactTabFilter.CANVASES -> item.artifact.kind == ArtifactKind.CANVAS
                }
                if (!kindOk) return@filter false
                if (q.isNotEmpty() && !item.artifact.title.lowercase().contains(q)) return@filter false
                val agentId = item.host.sessionSummary(item.artifact.sessionId)?.agentId.orEmpty()
                if (selectedAgents.isNotEmpty() && agentId !in selectedAgents) return@filter false
                val projKey = "${item.host.id}|${if (item.artifact.scratch) "" else item.artifact.project}"
                if (selectedProjects.isNotEmpty() && projKey !in selectedProjects) return@filter false
            }
            true
        }
        if (showRecentlyDeleted) {
            filtered.sortedByDescending { it.artifact.deletedAt ?: it.artifact.updatedAt }
        } else {
            val sortKey = when (sortMode) {
                ArtifactSortMode.RECENTLY_OPENED -> ArtifactSortKey.RECENTLY_OPENED
                ArtifactSortMode.RECENTLY_UPDATED -> ArtifactSortKey.RECENTLY_UPDATED
                ArtifactSortMode.NAME -> ArtifactSortKey.NAME
            }
            val byKey = filtered.associateBy { it.key }
            sortArtifactsList(
                items = filtered.map { it.host.id to it.artifact },
                sortKey = sortKey,
                openedTimestamps = openTimestamps,
            ).mapNotNull { (hid, art) -> byKey["$hid/${art.id}"] }
        }
    }

    val activeSelectedItems = remember(filteredItems, selectedKeys) {
        filteredItems.filter { it.key in selectedKeys }
    }

    val writingItems = allLiveItems.filter { it.artifact.editing.isNotEmpty() }
    val hasActiveSubFilters = selectedAgents.isNotEmpty() || selectedProjects.isNotEmpty() || searchQuery.isNotBlank()
    val nothingAnywhere = !isLoadingInitial && allLiveItems.isEmpty() && allTrashItems.isEmpty() && onlineHosts.isNotEmpty()

    val listState = rememberLazyListState()
    val topBarOverlayPad = LocalTopBarOverlayPadding.current
    val reportTopBarScrolled = LocalTopBarScrollReporter.current
    val topBarScrolled by rememberLazyListScrolledState(listState)
    LaunchedEffect(topBarScrolled, reportTopBarScrolled) {
        reportTopBarScrolled?.invoke(topBarScrolled)
    }
    val pullState = rememberPullToRefreshState()

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        PullToRefreshBox(
            isRefreshing = refreshing,
            state = pullState,
            onRefresh = {
                refreshing = true
                refreshTick++
            },
            indicator = {
                PullToRefreshDefaults.Indicator(
                    state = pullState,
                    isRefreshing = refreshing,
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .padding(top = topBarOverlayPad),
                )
            },
            modifier = Modifier.fillMaxSize(),
        ) {
            val requestBarHeightDp by app.requests.state.collectSliceAsState { it.barHeightDp }
            val closedBottomSafe = rememberClosedBottomSafeClearanceDp(minBottomWhenNoNavBar = 10.dp)
            val bottomClearance = (if (selecting) 152.dp else 86.dp) + closedBottomSafe + requestBarHeightDp.dp + 12.dp
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(
                    top = topBarOverlayPad + 8.dp,
                    bottom = bottomClearance,
                ),
                verticalArrangement = Arrangement.spacedBy(0.dp),
            ) {
                // Empty library guide when no live or deleted artifacts exist
                if (nothingAnywhere) {
                    item(key = "empty_library", contentType = "empty_library") {
                        ArtifactsEmptyGuide(onNavigate = onNavigate)
                    }
                } else {
                    // Header row (normal gallery vs Recently deleted view vs Multi-select mode)
                    item(key = "header", contentType = "header") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 20.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (showRecentlyDeleted) {
                                Box(
                                    modifier = Modifier
                                        .size(34.dp)
                                        .clip(CircleShape)
                                        .background(colors.subtle)
                                        .clickable { showRecentlyDeleted = false },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Back, size = 18.dp, tint = colors.ink)
                                }
                                Spacer(Modifier.width(10.dp))
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                val titleText = when {
                                    isLoadingInitial -> YuyuStrings.t("Artifacts")
                                    showRecentlyDeleted -> YuyuStrings.t("Recently deleted")
                                    else -> YuyuStrings.tf("%lld artifacts", filteredItems.size)
                                }
                                Text(
                                    text = titleText,
                                    style = YuyuType.hello,
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Spacer(Modifier.height(3.dp))
                                when {
                                    isLoadingInitial -> {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            DotMatrix(size = 12.dp, color = colors.fox, animated = true)
                                            Text(
                                                text = YuyuStrings.t("Reading the artifacts…"),
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                    }
                                    showRecentlyDeleted -> {
                                        Text(
                                            text = YuyuStrings.tf("%lld artifacts", allTrashItems.size),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                    exportingKey != null -> {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            DotMatrix(size = 12.dp, color = colors.control, animated = true)
                                            Text(
                                                text = YuyuStrings.t("Exporting…"),
                                                style = YuyuType.facts,
                                                color = colors.ink2,
                                            )
                                        }
                                    }
                                    writingItems.isNotEmpty() -> {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            DotMatrix(size = 12.dp)
                                            Text(
                                                text = YuyuStrings.tf("%lld is being written", writingItems.size),
                                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                                color = colors.ink,
                                            )
                                        }
                                    }
                                    else -> {
                                        Text(
                                            text = YuyuStrings.t("Pages, documents, and decks created in your sessions."),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                            Spacer(Modifier.width(8.dp))
                            if (selecting) {
                                YuyuButton(
                                    text = YuyuStrings.t("Done"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !deletingBatch,
                                    onClick = {
                                        selecting = false
                                        selectedKeys = emptySet()
                                    },
                                )
                            } else if (!showRecentlyDeleted) {
                                RoundToolIconButton(
                                    icon = YuyuIcon.Search,
                                    active = searchOpen || searchQuery.isNotBlank(),
                                    contentDescription = YuyuStrings.t("Filter by title"),
                                    onClick = {
                                        searchOpen = !searchOpen
                                        if (!searchOpen) searchQuery = ""
                                    },
                                )
                                Spacer(Modifier.width(8.dp))
                                RoundToolIconButton(
                                    icon = YuyuIcon.Refresh,
                                    active = refreshing,
                                    contentDescription = YuyuStrings.t("Refresh"),
                                    onClick = {
                                        refreshing = true
                                        refreshTick++
                                    },
                                )
                            }
                        }
                    }

                    // Expandable title filter bar (live gallery only)
                    if (!showRecentlyDeleted) {
                        item(key = "search_bar", contentType = "search_bar") {
                            AnimatedVisibility(visible = searchOpen) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 16.dp, vertical = 6.dp)
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(colors.subtle)
                                        .padding(horizontal = 12.dp, vertical = 9.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Search, size = 16.dp, tint = colors.ink3)
                                    Box(modifier = Modifier.weight(1f)) {
                                        if (searchQuery.isEmpty()) {
                                            Text(
                                                text = YuyuStrings.t("Filter by title"),
                                                style = YuyuType.button,
                                                color = colors.faint,
                                            )
                                        }
                                        BasicTextField(
                                            value = searchQuery,
                                            onValueChange = { searchQuery = it },
                                            singleLine = true,
                                            textStyle = YuyuType.button.copy(color = colors.ink),
                                            cursorBrush = SolidColor(colors.control),
                                            modifier = Modifier.fillMaxWidth(),
                                        )
                                    }
                                    if (searchQuery.isNotEmpty()) {
                                        YuyuIconView(
                                            icon = YuyuIcon.XCircle,
                                            size = 16.dp,
                                            tint = colors.ink3,
                                            modifier = Modifier.clickable { searchQuery = "" },
                                        )
                                    }
                                }
                            }
                        }

                        // Kind chips (All, Pages, Documents, Slides, Canvases) + Filter & Sort buttons
                        item(key = "filter_bar", contentType = "filter_bar") {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(top = 10.dp, bottom = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Row(
                                    modifier = Modifier
                                        .weight(1f)
                                        .horizontalScroll(rememberScrollState())
                                        .padding(start = 16.dp, end = 4.dp),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    val chips = listOf(
                                        ArtifactTabFilter.ALL to YuyuStrings.t("All"),
                                        ArtifactTabFilter.PAGES to YuyuStrings.t("Pages"),
                                        ArtifactTabFilter.DOCUMENTS to YuyuStrings.t("Documents"),
                                        ArtifactTabFilter.SLIDES to YuyuStrings.t("Slides"),
                                        ArtifactTabFilter.SHEETS to YuyuStrings.t("Sheets"),
                                        ArtifactTabFilter.DIAGRAMS to YuyuStrings.t("Diagrams"),
                                        ArtifactTabFilter.CANVASES to YuyuStrings.t("Canvases"),
                                    )
                                    chips.forEach { (kind, label) ->
                                        ArtifactFilterChip(
                                            label = label,
                                            selected = activeFilter == kind,
                                            onClick = { activeFilter = kind },
                                        )
                                    }
                                }
                                Spacer(Modifier.width(8.dp))
                                Row(
                                    modifier = Modifier.padding(end = 16.dp),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    RoundToolIconButton(
                                        icon = YuyuIcon.Filter,
                                        active = selectedAgents.isNotEmpty() || selectedProjects.isNotEmpty(),
                                        contentDescription = YuyuStrings.t("Filter"),
                                        onClick = { showFilterSheet = true },
                                    )
                                    RoundToolIconButton(
                                        icon = YuyuIcon.Sort,
                                        active = sortMode != ArtifactSortMode.RECENTLY_OPENED || groupMode != ArtifactGroupMode.FLAT,
                                        contentDescription = YuyuStrings.t("Sort and layout"),
                                        onClick = { showSortSheet = true },
                                    )
                                }
                            }
                        }
                    }

                    // Initial shimmer skeleton grid
                    if (isLoadingInitial && allLiveItems.isEmpty()) {
                        item(key = "skeleton_grid", contentType = "skeleton_grid") {
                            ArtifactSkeletonGrid()
                        }
                    } else if (scopedHosts.isEmpty()) {
                        item(key = "no_hosts", contentType = "no_hosts") {
                            YuyuCard(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.t("No computer yet"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    text = YuyuStrings.t("Artifacts show here once a computer is added."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                                Spacer(Modifier.height(12.dp))
                                YuyuButton(
                                    text = YuyuStrings.t("Add a computer"),
                                    icon = YuyuIcon.Plus,
                                    onClick = { onNavigate(AppRoute.AddComputer) },
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                        }
                    } else if (filteredItems.isEmpty()) {
                        item(key = "empty_filtered", contentType = "empty_filtered") {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 24.dp, vertical = 32.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                YuyuIconView(
                                    icon = if (showRecentlyDeleted) YuyuIcon.Trash else YuyuIcon.Artifacts,
                                    size = 32.dp,
                                    tint = colors.faint,
                                )
                                Text(
                                    text = if (showRecentlyDeleted) {
                                        YuyuStrings.t("Recently deleted is empty.")
                                    } else {
                                        YuyuStrings.t("No artifact matches these filters.")
                                    },
                                    style = YuyuType.rowTitle,
                                    color = colors.ink2,
                                )
                                if (!showRecentlyDeleted && (activeFilter != ArtifactTabFilter.ALL || hasActiveSubFilters)) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Clear filters"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = {
                                            activeFilter = ArtifactTabFilter.ALL
                                            selectedAgents = emptySet()
                                            selectedProjects = emptySet()
                                            searchQuery = ""
                                        },
                                    )
                                }
                            }
                        }
                    } else if (showRecentlyDeleted) {
                        item(key = "trash_note", contentType = "trash_note") {
                            Text(
                                text = YuyuStrings.t("Items stay in Recently deleted for 30 days, then are permanently deleted with all versions."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
                            )
                        }
                        val pairs = filteredItems.chunked(2)
                        items(
                            items = pairs,
                            key = { row -> "trash_" + row.joinToString("_") { it.key } },
                            contentType = { "artifact_row_trash" },
                        ) { pair ->
                            ArtifactTwoColumnRow(
                                pair = pair,
                                showHostName = scopedHosts.size > 1,
                                inTrash = true,
                                sessionTagId = null,
                                selecting = false,
                                selectedKeys = emptySet(),
                                onClick = { item -> openArtifactItem(item) },
                                onLongClick = { item -> actionTarget = item },
                            )
                        }
                    } else {
                        // Two-column grid grouped Flat or By project
                        when (groupMode) {
                            ArtifactGroupMode.FLAT -> {
                                val pairs = filteredItems.chunked(2)
                                items(
                                    items = pairs,
                                    key = { row -> "flat_" + row.joinToString("_") { it.key } },
                                    contentType = { "artifact_row" },
                                ) { pair ->
                                    ArtifactTwoColumnRow(
                                        pair = pair,
                                        showHostName = scopedHosts.size > 1,
                                        inTrash = false,
                                        sessionTagId = null,
                                        selecting = selecting,
                                        selectedKeys = selectedKeys,
                                        onClick = { item ->
                                            if (selecting) toggleSelection(item.key) else openArtifactItem(item)
                                        },
                                        onLongClick = { item ->
                                            if (selecting) toggleSelection(item.key) else actionTarget = item
                                        },
                                    )
                                }
                            }
                            ArtifactGroupMode.PROJECT -> {
                                val groups = filteredItems.groupBy { item ->
                                    "${item.host.id}|${if (item.artifact.scratch) "" else item.artifact.project}"
                                }.values.toList()
                                groups.forEach { groupItems ->
                                    val first = groupItems.first()
                                    val projTitle = artifactHostProjectName(
                                        first.host,
                                        first.artifact.project,
                                        first.artifact.scratch,
                                    )
                                    val projIcon = if (first.artifact.scratch) {
                                        null
                                    } else {
                                        hostStateById[first.host.id]?.projectIcon(first.artifact.project)
                                    }
                                    item(
                                        key = "proj_hdr_${first.host.id}_${first.artifact.project}_${first.artifact.scratch}",
                                        contentType = "artifact_project_header",
                                    ) {
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            if (first.artifact.scratch) {
                                                YuyuIconView(icon = YuyuIcon.Chat, size = 14.dp, tint = colors.ink3)
                                            } else {
                                                ProjectIconMark(
                                                    icon = projIcon,
                                                    size = 15.dp,
                                                    defaultTint = colors.folder,
                                                    iconDefaultTint = colors.iconInk,
                                                )
                                            }
                                            Text(
                                                text = projTitle,
                                                style = YuyuType.section,
                                                color = colors.ink2,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f, fill = false),
                                            )
                                            Text(
                                                text = groupItems.size.toString(),
                                                style = YuyuType.facts,
                                                color = colors.faint,
                                            )
                                            Spacer(Modifier.weight(1f))
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                            ) {
                                                HostSystemIcon(
                                                    system = first.host.state.value.platform,
                                                    size = 12.dp,
                                                    tint = colors.ink3,
                                                )
                                                Text(
                                                    text = first.host.state.value.name,
                                                    style = YuyuType.facts,
                                                    color = colors.ink3,
                                                )
                                            }
                                        }
                                    }
                                    val pairs = groupItems.chunked(2)
                                    items(
                                        items = pairs,
                                        key = { row -> "proj_" + row.joinToString("_") { it.key } },
                                        contentType = { "artifact_row" },
                                    ) { pair ->
                                        ArtifactTwoColumnRow(
                                            pair = pair,
                                            showHostName = false,
                                            inTrash = false,
                                            sessionTagId = null,
                                            selecting = selecting,
                                            selectedKeys = selectedKeys,
                                            onClick = { item ->
                                                if (selecting) toggleSelection(item.key) else openArtifactItem(item)
                                            },
                                            onLongClick = { item ->
                                                if (selecting) toggleSelection(item.key) else actionTarget = item
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // Recently deleted bottom entry row (visible in live gallery when trash has items)
                    if (!showRecentlyDeleted && !selecting && allTrashItems.isNotEmpty()) {
                        item(key = "recently_deleted_entry", contentType = "recently_deleted_entry") {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 14.dp)
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(colors.card)
                                    .border(0.5.dp, colors.line, RoundedCornerShape(14.dp))
                                    .clickable { showRecentlyDeleted = true }
                                    .padding(horizontal = 14.dp, vertical = 13.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Trash, size = 18.dp, tint = colors.iconInk)
                                Text(
                                    text = YuyuStrings.t("Recently deleted"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = allTrashItems.size.toString(),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                            }
                        }
                    }

                    // Offline hosts and host load errors
                    offlineHosts.forEach { host ->
                        item(key = "offline_${host.id}") {
                            Text(
                                text = YuyuStrings.tf("%@ is offline. Its artifacts show here once it is back.", host.state.value.name),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp),
                            )
                        }
                    }
                    onlineHosts.forEach { host ->
                        val err = buckets[host.id]?.error
                        if (!err.isNullOrBlank()) {
                            item(key = "err_${host.id}") {
                                SelectionContainer {
                                    Text(
                                        text = "${host.state.value.name}: $err",
                                        style = YuyuType.facts,
                                        color = colors.danger,
                                        modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // Multi-select bottom action bar
        if (selecting) {
            val allVisibleKeys = remember(filteredItems) { filteredItems.map { it.key }.toSet() }
            val allPicked = allVisibleKeys.isNotEmpty() && allVisibleKeys.all { it in selectedKeys }
            Row(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(start = 16.dp, end = 16.dp, bottom = 92.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(colors.card)
                    .border(0.5.dp, colors.line, RoundedCornerShape(18.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = YuyuStrings.tf("%lld selected", activeSelectedItems.size),
                    style = YuyuType.rowTitle.copy(fontSize = 14.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = if (allPicked) YuyuStrings.t("Deselect all") else YuyuStrings.t("Select all"),
                    style = YuyuType.buttonSmall,
                    color = colors.control,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(enabled = !deletingBatch && allVisibleKeys.isNotEmpty()) {
                            selectedKeys = if (allPicked) emptySet() else allVisibleKeys
                        }
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                )
                YuyuButton(
                    text = if (deletingBatch) YuyuStrings.t("Deleting…") else YuyuStrings.t("Delete"),
                    style = YuyuButtonStyle.Danger,
                    compact = true,
                    enabled = activeSelectedItems.isNotEmpty() && !deletingBatch,
                    onClick = { confirmMultiDelete = true },
                )
            }
        }
    }

    // Sort & layout bottom sheet
    if (showSortSheet) {
        ModalBottomSheet(
            onDismissRequest = { showSortSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Sort"),
                    style = YuyuType.section,
                    color = colors.ink3,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                )
                SheetCheckRow(
                    icon = YuyuIcon.History,
                    title = YuyuStrings.t("Recently opened"),
                    checked = sortMode == ArtifactSortMode.RECENTLY_OPENED,
                    onClick = { sortMode = ArtifactSortMode.RECENTLY_OPENED },
                )
                SheetCheckRow(
                    icon = YuyuIcon.Clock,
                    title = YuyuStrings.t("Recently updated"),
                    checked = sortMode == ArtifactSortMode.RECENTLY_UPDATED,
                    onClick = { sortMode = ArtifactSortMode.RECENTLY_UPDATED },
                )
                SheetCheckRow(
                    icon = YuyuIcon.Text,
                    title = YuyuStrings.t("Name"),
                    checked = sortMode == ArtifactSortMode.NAME,
                    onClick = { sortMode = ArtifactSortMode.NAME },
                )
                HorizontalDivider(color = colors.line, thickness = 0.5.dp, modifier = Modifier.padding(vertical = 6.dp))
                Text(
                    text = YuyuStrings.t("Layout"),
                    style = YuyuType.section,
                    color = colors.ink3,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                )
                SheetCheckRow(
                    icon = YuyuIcon.Grid,
                    title = YuyuStrings.t("Flat"),
                    checked = groupMode == ArtifactGroupMode.FLAT,
                    onClick = { groupMode = ArtifactGroupMode.FLAT },
                )
                SheetCheckRow(
                    icon = YuyuIcon.Folder,
                    title = YuyuStrings.t("By project"),
                    checked = groupMode == ArtifactGroupMode.PROJECT,
                    onClick = { groupMode = ArtifactGroupMode.PROJECT },
                )
                Spacer(Modifier.height(18.dp))
            }
        }
    }

    // 按 Agent / 项目筛选 BottomSheet
    if (showFilterSheet) {
        val agentChoices = remember(allLiveItems) {
            allLiveItems.mapNotNull { item ->
                val aid = item.host.sessionSummary(item.artifact.sessionId)?.agentId ?: return@mapNotNull null
                aid to artifactHostAgentName(item.host, aid)
            }.distinctBy { it.first }.sortedBy { it.second }
        }
        val projectChoices = remember(allLiveItems, scopedHosts.size, hostStateById) {
            allLiveItems.map { item ->
                val key = "${item.host.id}|${if (item.artifact.scratch) "" else item.artifact.project}"
                val pName = artifactHostProjectName(item.host, item.artifact.project, item.artifact.scratch)
                val hostState = hostStateById[item.host.id]
                val display = if (scopedHosts.size > 1) "$pName · ${hostState?.name ?: item.host.knownHost.name}" else pName
                val pIcon = if (item.artifact.scratch) null else hostState?.projectIcon(item.artifact.project)
                Triple(key, display, Pair(item.artifact.scratch, pIcon))
            }.distinctBy { it.first }.sortedBy { it.second }
        }
        ModalBottomSheet(
            onDismissRequest = { showFilterSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = YuyuStrings.t("Filter"),
                        style = YuyuType.navTitle,
                        color = colors.ink,
                        modifier = Modifier.weight(1f),
                    )
                    if (selectedAgents.isNotEmpty() || selectedProjects.isNotEmpty()) {
                        Text(
                            text = YuyuStrings.t("Reset"),
                            style = YuyuType.buttonSmall,
                            color = colors.control,
                            modifier = Modifier
                                .clickable {
                                    selectedAgents = emptySet()
                                    selectedProjects = emptySet()
                                }
                                .padding(6.dp),
                        )
                    }
                }
                if (agentChoices.isNotEmpty()) {
                    Text(
                        text = YuyuStrings.t("Agent"),
                        style = YuyuType.section,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                    SheetCheckRow(
                        icon = YuyuIcon.Bot,
                        title = YuyuStrings.t("Any agent"),
                        checked = selectedAgents.isEmpty(),
                        onClick = { selectedAgents = emptySet() },
                    )
                    agentChoices.forEach { (aid, name) ->
                        val checked = aid in selectedAgents
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .clickable {
                                    selectedAgents = if (checked) selectedAgents - aid else selectedAgents + aid
                                }
                                .padding(horizontal = 10.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            AgentMark(agentId = aid, size = 18.dp)
                            Text(
                                text = name,
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (checked) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
                            }
                        }
                    }
                }
                if (projectChoices.isNotEmpty()) {
                    HorizontalDivider(color = colors.line, thickness = 0.5.dp, modifier = Modifier.padding(vertical = 6.dp))
                    Text(
                        text = YuyuStrings.t("Project"),
                        style = YuyuType.section,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                    SheetCheckRow(
                        icon = YuyuIcon.FolderLibrary,
                        title = YuyuStrings.t("All projects"),
                        checked = selectedProjects.isEmpty(),
                        onClick = { selectedProjects = emptySet() },
                    )
                    projectChoices.forEach { (key, label, meta) ->
                        val checked = key in selectedProjects
                        val (isScratch, projectIcon) = meta
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .clickable {
                                    selectedProjects = if (checked) selectedProjects - key else selectedProjects + key
                                }
                                .padding(horizontal = 10.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            if (isScratch) {
                                YuyuIconView(icon = YuyuIcon.Chat, size = 18.dp, tint = colors.iconInk)
                            } else {
                                ProjectIconMark(
                                    icon = projectIcon,
                                    size = 18.dp,
                                    defaultTint = colors.folder,
                                    iconDefaultTint = colors.iconInk,
                                )
                            }
                            Text(
                                text = label,
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (checked) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
                            }
                        }
                    }
                }
                Spacer(Modifier.height(18.dp))
            }
        }
    }

    // Long-press action sheet matching iOS PR #222 ArtifactActions
    actionTarget?.let { item ->
        val isDeleted = item.artifact.deletedAt != null
        val copyPathValue = item.artifact.copyablePath()
        ModalBottomSheet(
            onDismissRequest = { actionTarget = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = item.artifact.title,
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
                HorizontalDivider(color = colors.line, thickness = 0.5.dp, modifier = Modifier.padding(vertical = 4.dp))
                if (isDeleted) {
                    SheetActionRow(
                        icon = YuyuIcon.Eye,
                        title = YuyuStrings.t("Open"),
                        onClick = {
                            actionTarget = null
                            openArtifactItem(item)
                        },
                    )
                    SheetActionRow(
                        icon = YuyuIcon.Undo,
                        title = YuyuStrings.t("Restore"),
                        onClick = {
                            actionTarget = null
                            scope.launch {
                                runCatching { item.host.client.undeleteArtifact(item.artifact.id) }
                                    .onSuccess {
                                        loadHost(item.host)
                                        app.showToast(YuyuStrings.t("Restored"))
                                    }
                                    .onFailure { app.showToast(it.message ?: YuyuStrings.t("Failed")) }
                            }
                        },
                    )
                    HorizontalDivider(color = colors.line, thickness = 0.5.dp, modifier = Modifier.padding(vertical = 4.dp))
                    SheetActionRow(
                        icon = YuyuIcon.Trash,
                        title = YuyuStrings.t("Delete permanently…"),
                        danger = true,
                        onClick = {
                            actionTarget = null
                            permanentDeleteTarget = item
                        },
                    )
                } else {
                    item.published?.takeUnless { it.takenDown || item.artifact.isUnknownType }?.let { pub ->
                        SheetActionRow(
                            icon = YuyuIcon.External,
                            title = YuyuStrings.t("Open in browser"),
                            onClick = {
                                actionTarget = null
                                scope.launch {
                                    val url = if (pub.target == SharingTarget.KETTU) {
                                        runCatching { item.host.client.openSharedLink(item.artifact.id) }.getOrNull() ?: pub.url
                                    } else {
                                        pub.url
                                    }
                                    openExternalUrl(context, url)
                                }
                            },
                        )
                        SheetActionRow(
                            icon = YuyuIcon.Link,
                            title = YuyuStrings.t("Copy link"),
                            onClick = {
                                actionTarget = null
                                clipboard.setText(AnnotatedString(pub.url))
                                app.showToast(YuyuStrings.t("Copied link"))
                            },
                        )
                    }
                    val hostSupportsSharing = buckets[item.host.id]?.sharing?.canShare(item.artifact.id) == true
                    val canShareItem = hostSupportsSharing && !item.artifact.isUnknownType
                    if (canShareItem) {
                        SheetActionRow(
                            icon = YuyuIcon.Share,
                            title = YuyuStrings.t("Share…"),
                            onClick = {
                                actionTarget = null
                                openArtifactItem(item, initialSheet = "share")
                            },
                        )
                    }
                    SheetActionRow(
                        icon = YuyuIcon.History,
                        title = YuyuStrings.t("Version history"),
                        onClick = {
                            actionTarget = null
                            openArtifactItem(item, initialSheet = "versions")
                        },
                    )
                    if (!item.artifact.isUnknownType || item.openComments > 0) {
                        SheetActionRow(
                            icon = YuyuIcon.Comment,
                            title = YuyuStrings.t("Comments"),
                            onClick = {
                                actionTarget = null
                                openArtifactItem(item, initialSheet = "comments")
                            },
                        )
                    }
                    exportFormatsForKind(item.artifact.kind).forEach { format ->
                        SheetActionRow(
                            icon = if (format == ArtifactExportFormat.PDF) YuyuIcon.Pdf else YuyuIcon.Download,
                            title = exportActionLabel(format),
                            onClick = {
                                actionTarget = null
                                triggerExport(item, format)
                            },
                        )
                    }
                    HorizontalDivider(color = colors.line, thickness = 0.5.dp, modifier = Modifier.padding(vertical = 4.dp))
                    SheetActionRow(
                        icon = YuyuIcon.CheckCircle,
                        title = YuyuStrings.t("Select"),
                        onClick = {
                            actionTarget = null
                            selecting = true
                            selectedKeys = setOf(item.key)
                        },
                    )
                    SheetActionRow(
                        icon = YuyuIcon.Rename,
                        title = YuyuStrings.t("Rename…"),
                        onClick = {
                            actionTarget = null
                            renameDraft = item.artifact.title
                            renameTarget = item
                        },
                    )
                    if (item.artifact.sessionId.isNotBlank() && !item.artifact.isImported) {
                        SheetActionRow(
                            icon = YuyuIcon.Chat,
                            title = YuyuStrings.t("Open its session"),
                            onClick = {
                                actionTarget = null
                                onNavigate(AppRoute.Session(SessionRef(item.host.id, item.artifact.sessionId)))
                            },
                        )
                    }
                    if (copyPathValue != null) {
                        SheetActionRow(
                            icon = YuyuIcon.Copy,
                            title = YuyuStrings.t("Copy path"),
                            onClick = {
                                actionTarget = null
                                clipboard.setText(AnnotatedString(copyPathValue))
                                app.showToast(YuyuStrings.t("Copied"))
                            },
                        )
                    }
                    HorizontalDivider(color = colors.line, thickness = 0.5.dp, modifier = Modifier.padding(vertical = 4.dp))
                    SheetActionRow(
                        icon = YuyuIcon.Trash,
                        title = YuyuStrings.t("Move to Recently deleted"),
                        danger = true,
                        onClick = {
                            actionTarget = null
                            scope.launch {
                                runCatching { item.host.client.deleteArtifact(item.artifact.id, permanently = false) }
                                    .onSuccess {
                                        loadHost(item.host)
                                        app.showAsyncToast(
                                            message = YuyuStrings.tf("Moved “%@” to Recently deleted", item.artifact.title),
                                            actionLabel = YuyuStrings.t("Undo"),
                                            onAction = {
                                                runCatching { item.host.client.undeleteArtifact(item.artifact.id) }
                                                    .onSuccess {
                                                        scope.launch { loadHost(item.host) }
                                                    }
                                                    .onFailure { err ->
                                                        if (err is kotlinx.coroutines.CancellationException) throw err
                                                        app.showToast(
                                                            err.message?.takeIf { it.isNotBlank() }
                                                                ?: YuyuStrings.t("Undo failed"),
                                                        )
                                                    }
                                            },
                                        )
                                    }
                                    .onFailure { app.showToast(it.message ?: YuyuStrings.t("Failed")) }
                            }
                        },
                    )
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }

    // Multi-delete confirmation dialog
    if (confirmMultiDelete) {
        val targets = activeSelectedItems
        val publishedCount = targets.count { it.published != null }
        val messageText = if (publishedCount > 0) {
            if (YuyuStrings.isChinese()) {
                "这些产物将移到「最近删除」保留 30 天。其中 $publishedCount 个已发布的链接在删除期间将无法访问。"
            } else {
                CountForms.english(
                    "They move to Recently deleted for 30 days. " +
                        "%lld published {link|links} will stop working while deleted.",
                    publishedCount,
                )
            }
        } else {
            YuyuStrings.t("They move to Recently deleted and stay there for 30 days before being removed for good.")
        }
        AlertDialog(
            onDismissRequest = { confirmMultiDelete = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (targets.size == 1) {
                        YuyuStrings.tf("Delete “%@”?", targets.first().artifact.title)
                    } else {
                        YuyuStrings.tf("Delete %lld artifacts?", targets.size)
                    },
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(text = messageText, style = YuyuType.body, color = colors.ink2)
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmMultiDelete = false
                        if (targets.isEmpty()) return@TextButton
                        deletingBatch = true
                        scope.launch {
                            val deleted = ArrayList<GalleryArtifactItem>()
                            for (t in targets) {
                                val ok = runCatching { t.host.client.deleteArtifact(t.artifact.id, permanently = false) }.isSuccess
                                if (ok) deleted.add(t)
                            }
                            deleted.map { it.host }.distinctBy { it.id }.forEach { loadHost(it) }
                            deletingBatch = false
                            selecting = false
                            selectedKeys = emptySet()
                            if (deleted.isNotEmpty()) {
                                val toastMsg = if (deleted.size == 1) {
                                    YuyuStrings.tf("Moved “%@” to Recently deleted", deleted.first().artifact.title)
                                } else {
                                    if (YuyuStrings.isChinese()) {
                                        "已将 ${deleted.size} 个产物移到最近删除"
                                    } else {
                                        CountForms.english("Moved %lld {artifact|artifacts} to Recently deleted", deleted.size)
                                    }
                                }
                                app.showAsyncToast(
                                    message = toastMsg,
                                    actionLabel = YuyuStrings.t("Undo"),
                                    onAction = {
                                        var firstError: Throwable? = null
                                        deleted.forEach { d ->
                                            runCatching { d.host.client.undeleteArtifact(d.artifact.id) }
                                                .onFailure { err ->
                                                    if (err is kotlinx.coroutines.CancellationException) throw err
                                                    if (firstError == null) firstError = err
                                                }
                                        }
                                        scope.launch {
                                            deleted.map { it.host }.distinctBy { it.id }.forEach { loadHost(it) }
                                        }
                                        firstError?.let { err ->
                                            app.showToast(
                                                err.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Undo failed"),
                                            )
                                        }
                                    },
                                )
                            }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmMultiDelete = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    // 重命名对话框
    renameTarget?.let { item ->
        AlertDialog(
            onDismissRequest = { renameTarget = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Rename artifact"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                OutlinedTextField(
                    value = renameDraft,
                    onValueChange = { if (it.length <= Artifacts.TITLE_CHARS) renameDraft = it },
                    singleLine = true,
                    placeholder = { Text(YuyuStrings.t("Title")) },
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(
                    enabled = renameDraft.trim().isNotEmpty(),
                    onClick = {
                        val trimmed = renameDraft.trim()
                        renameTarget = null
                        scope.launch {
                            runCatching { item.host.client.renameArtifact(item.artifact.id, trimmed) }
                                .onSuccess { loadHost(item.host) }
                                .onFailure { app.showToast(it.message ?: YuyuStrings.t("Failed")) }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Rename"), color = colors.control)
                }
            },
            dismissButton = {
                TextButton(onClick = { renameTarget = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    // 永久删除二次确认对话框
    permanentDeleteTarget?.let { item ->
        AlertDialog(
            onDismissRequest = { permanentDeleteTarget = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Delete permanently?"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    text = YuyuStrings.tf("“%@” and all of its versions will be permanently deleted. This can't be undone.", item.artifact.title),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        permanentDeleteTarget = null
                        scope.launch {
                            runCatching { item.host.client.deleteArtifact(item.artifact.id, permanently = true) }
                                .onSuccess {
                                    clearArtifactWebStorage(item.host.id, item.artifact.id)
                                    loadHost(item.host)
                                    app.showToast(YuyuStrings.t("Deleted"))
                                }
                                .onFailure { app.showToast(it.message ?: YuyuStrings.t("Failed")) }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { permanentDeleteTarget = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

// ============================================================================
// 2. SessionArtifactsPanelScreen：单会话 / 项目 Artifacts 面板页
// ============================================================================

/**
 * 单个会话产出的 Artifacts 面板页。
 * 展示该会话（及所在项目）创建的全部 Artifact，标出「This session」，点击进入 ArtifactViewerScreen。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionArtifactsPanelScreen(
    app: AppModel,
    host: HostModel,
    sessionRef: SessionRef,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _langGuard = langVersion
    val colors = Palette.colors
    val hostUi by host.state.collectAsState()
    val summary = host.sessionSummary(sessionRef.sessionId)
    val projectPath = summary?.projectPath.orEmpty()
    val projectName = artifactHostProjectName(host, projectPath, summary?.scratch == true)

    var allArtifacts by remember { mutableStateOf<List<ArtifactSummary>>(emptyList()) }
    var sharing by remember { mutableStateOf<SharingStatus?>(null) }
    var commentCounts by remember { mutableStateOf<Map<String, Int>>(emptyMap()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var onlyThisSession by remember { mutableStateOf(true) }
    var reloadTick by remember { mutableIntStateOf(0) }

    LaunchedEffect(host.id, sessionRef.sessionId, reloadTick) {
        loading = true
        error = null
        runCatchingActive {
            val list = host.client.artifacts(deleted = false)
            val sh = runCatchingActive { if (host.client.publishes()) host.client.sharingStatus() else null }.getOrNull()
            allArtifacts = list
            sharing = sh
            // 若当前会话尚无产物但同项目下有产物，自动切到展示同项目产物，避免空屏幕
            if (list.none { it.sessionId == sessionRef.sessionId } &&
                projectPath.isNotBlank() &&
                list.any { it.project == projectPath && !it.scratch }
            ) {
                onlyThisSession = false
            }
            val relevant = list.filter {
                it.sessionId == sessionRef.sessionId || (projectPath.isNotBlank() && it.project == projectPath && !it.scratch)
            }
            val counts = LinkedHashMap<String, Int>()
            coroutineScope {
                relevant.take(20).map { art ->
                    async {
                        val threads = runCatchingActive { host.client.artifactComments(art.id) }.getOrNull()
                        if (threads != null) art.id to threads.count { !it.isResolved } else null
                    }
                }.awaitAll().filterNotNull().forEach { (id, cnt) -> counts[id] = cnt }
            }
            commentCounts = counts
        }.onFailure {
            error = it.message ?: YuyuStrings.t("Failed to load")
        }
        loading = false
    }

    val sessionItems = remember(allArtifacts, sharing, commentCounts, sessionRef.sessionId) {
        allArtifacts
            .filter { it.sessionId == sessionRef.sessionId }
            .sortedByDescending { it.updatedAt }
            .map { art ->
                GalleryArtifactItem(
                    host = host,
                    artifact = art,
                    published = sharing?.page(art.id),
                    openComments = commentCounts[art.id] ?: 0,
                )
            }
    }

    val projectItems = remember(allArtifacts, sharing, commentCounts, projectPath, sessionRef.sessionId) {
        allArtifacts
            .filter {
                it.sessionId == sessionRef.sessionId ||
                    (projectPath.isNotBlank() && it.project == projectPath && !it.scratch)
            }
            .sortedByDescending { it.updatedAt }
            .map { art ->
                GalleryArtifactItem(
                    host = host,
                    artifact = art,
                    published = sharing?.page(art.id),
                    openComments = commentCounts[art.id] ?: 0,
                )
            }
    }

    val shownItems = if (onlyThisSession) sessionItems else projectItems

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        // 顶部导航栏
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.app)
                .topSafeInsetPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(38.dp)
                        .clip(CircleShape)
                        .background(colors.card)
                        .border(0.5.dp, colors.line, CircleShape)
                        .clickable(onClick = onBack),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Back, size = 18.dp, tint = colors.ink)
                }
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .padding(horizontal = 10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = YuyuStrings.t("Artifacts"),
                        style = YuyuType.navTitle,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = summary?.title?.takeIf { it.isNotBlank() } ?: projectName,
                        style = YuyuType.facts,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                RoundToolIconButton(
                    icon = YuyuIcon.Refresh,
                    active = loading,
                    contentDescription = YuyuStrings.t("Refresh"),
                    onClick = { reloadTick++ },
                )
            }
            HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
        }

        // 会话 / 项目范围切换胶囊
        if (projectPath.isNotBlank()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ArtifactFilterChip(
                    label = "${YuyuStrings.t("This session")} (${sessionItems.size})",
                    selected = onlyThisSession,
                    onClick = { onlyThisSession = true },
                )
                ArtifactFilterChip(
                    label = "${YuyuStrings.t("In this project")} (${projectItems.size})",
                    selected = !onlyThisSession,
                    onClick = { onlyThisSession = false },
                )
            }
        }

        if (loading) {
            ArtifactSkeletonGrid()
        } else if (error != null) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                SelectionContainer {
                    Text(text = error.orEmpty(), style = YuyuType.facts, color = colors.danger)
                }
                YuyuButton(
                    text = YuyuStrings.t("Retry"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = { reloadTick++ },
                )
            }
        } else if (shownItems.isEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 48.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Artifacts, size = 32.dp, tint = colors.faint)
                Text(
                    text = YuyuStrings.t("No artifacts in this session yet"),
                    style = YuyuType.rowTitle,
                    color = colors.ink2,
                )
                Text(
                    text = YuyuStrings.t("Ask the agent for a report, a deck or a prototype."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(top = 4.dp, bottom = 36.dp),
            ) {
                val pairs = shownItems.chunked(2)
                items(pairs, key = { row -> "sess_art_" + row.joinToString("_") { it.key } }) { pair ->
                    ArtifactTwoColumnRow(
                        pair = pair,
                        showHostName = false,
                        inTrash = false,
                        sessionTagId = sessionRef.sessionId,
                        onClick = { item ->
                            onNavigate(AppRoute.Artifact(host.id, item.artifact.id))
                        },
                        onLongClick = { item ->
                            onNavigate(AppRoute.Artifact(host.id, item.artifact.id, initialSheet = "versions"))
                        },
                    )
                }
            }
        }
        // 保持 hostUi 订阅避免未使用告警
        if (hostUi.id.isEmpty()) Spacer(Modifier.height(0.dp))
    }
}

// ============================================================================
// 画廊卡片与视觉子组件
// ============================================================================

@Composable
private fun ArtifactTwoColumnRow(
    pair: List<GalleryArtifactItem>,
    showHostName: Boolean,
    inTrash: Boolean,
    sessionTagId: String?,
    selecting: Boolean = false,
    selectedKeys: Set<String> = emptySet(),
    onClick: (GalleryArtifactItem) -> Unit,
    onLongClick: (GalleryArtifactItem) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 5.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        pair.forEach { item ->
            ArtifactGalleryCard(
                item = item,
                showHostName = showHostName,
                inTrash = inTrash,
                isFromThisSession = sessionTagId != null && item.artifact.sessionId == sessionTagId,
                selecting = selecting,
                selected = item.key in selectedKeys,
                onClick = { onClick(item) },
                onLongClick = { onLongClick(item) },
                modifier = Modifier.weight(1f),
            )
        }
        if (pair.size == 1) {
            Spacer(Modifier.weight(1f))
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ArtifactGalleryCard(
    item: GalleryArtifactItem,
    showHostName: Boolean,
    inTrash: Boolean,
    isFromThisSession: Boolean,
    selecting: Boolean = false,
    selected: Boolean = false,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val haptic = LocalHapticFeedback.current
    val art = item.artifact
    val kindPal = artifactKindPalette(art.kind)
    val agentId = item.host.sessionSummary(art.sessionId)?.agentId
    val projectName = artifactHostProjectName(item.host, art.project, art.scratch)
    val versionLabel = if ((art.kind == ArtifactKind.CANVAS || art.kind == ArtifactKind.DIAGRAM) && art.pages >= 2) {
        YuyuStrings.tf("%lld pages", art.pages)
    } else {
        "v${art.version}"
    }
    val shape = RoundedCornerShape(16.dp)
    val borderColor = if (selecting && selected) colors.control else colors.line
    val borderWidth = if (selecting && selected) 1.5.dp else 0.5.dp

    Column(
        modifier = modifier
            .clip(shape)
            .background(colors.card)
            .border(borderWidth, borderColor, shape)
            .combinedClickable(
                onClick = onClick,
                onLongClick = {
                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                    onLongClick()
                },
            )
            .padding(11.dp)
            .alpha(if (inTrash) 0.78f else 1f),
    ) {
        // Title row (with multi-select checkmark indicator when in selection mode)
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            YuyuIconView(icon = kindPal.symbolIcon, size = 13.dp, tint = kindPal.color)
            Text(
                text = art.title.ifBlank { YuyuStrings.t("Untitled") },
                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (selecting) {
                Box(
                    modifier = Modifier
                        .size(20.dp)
                        .clip(CircleShape)
                        .background(if (selected) colors.control else Color.Transparent)
                        .border(
                            width = 1.5.dp,
                            color = if (selected) colors.control else colors.faint,
                            shape = CircleShape,
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    if (selected) {
                        YuyuIconView(icon = YuyuIcon.Check, size = 12.dp, tint = Color.White)
                    }
                }
            }
        }

        Spacer(Modifier.height(3.dp))

        // 元信息行：Agent 标志 + 种类/版本 + 时间 + 评论数/分享徽章
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            if (agentId != null) {
                AgentMark(agentId = agentId, size = 12.dp)
            }
            Text(
                text = "${artifactKindShortName(art.kind)} · $versionLabel · ${formatArtifactShortTime(art.updatedAt)}",
                style = YuyuType.tag.copy(fontSize = 11.5.sp),
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (item.openComments > 0) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Comment, size = 11.dp, tint = colors.control)
                    Text(
                        text = item.openComments.toString(),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                    )
                }
            }
            when (item.access) {
                ShareAccess.PUBLIC -> YuyuIconView(icon = YuyuIcon.Globe, size = 12.dp, tint = colors.ink3)
                ShareAccess.CODE -> YuyuIconView(icon = YuyuIcon.Key, size = 12.dp, tint = colors.ink3)
                ShareAccess.PRIVATE -> YuyuIconView(icon = YuyuIcon.Lock, size = 12.dp, tint = colors.ink3)
                null -> if (item.published?.takenDown == true) {
                    YuyuIconView(
                        icon = YuyuIcon.Alert,
                        size = 12.dp,
                        tint = colors.ink3,
                        contentDescription = YuyuStrings.t("Taken down"),
                    )
                }
            }
        }

        // 所属项目与主机信息
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.padding(top = 2.dp),
        ) {
            Text(
                text = if (showHostName) "$projectName · ${item.host.state.value.name}" else projectName,
                style = YuyuType.tag,
                color = colors.faint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (inTrash && art.deletedAt != null) {
                val daysLeft = Artifacts.daysLeft(art.deletedAt!!, item.host.state.value.hostNow())
                Text(
                    text = YuyuStrings.tf("%lld days left", daysLeft),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = if (daysLeft <= 3) colors.dangerStrong else colors.ink3,
                )
            }
        }

        Spacer(Modifier.height(9.dp))

        // 内嵌语义色带预览面板（对标 iOS ArtifactCardPanel）
        ArtifactCardPreviewPanel(
            kind = art.kind,
            writing = art.editing.isNotEmpty() && !inTrash,
            thisSession = isFromThisSession,
            shimmering = false,
        )
    }
}

/** Artifact 卡片内嵌预览面板：底部语义径向柔光 + 种类草图（或加载态同步扫光带）。 */
@Composable
internal fun ArtifactCardPreviewPanel(
    kind: ArtifactKind,
    writing: Boolean,
    thisSession: Boolean,
    shimmering: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val kindPal = artifactKindPalette(kind)
    val panelShape = RoundedCornerShape(11.dp)
    val pageBg = if (colors.isDark) Color(0xFF303034) else Color.White
    val lineColor = if (colors.isDark) Color.White.copy(alpha = 0.14f) else Color.Black.copy(alpha = 0.09f)
    val strongColor = if (colors.isDark) Color.White.copy(alpha = 0.22f) else Color.Black.copy(alpha = 0.17f)

    val shimmerTimeMs = remember30FpsTimeMsState(active = shimmering)

    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(110.dp)
            .clip(panelShape)
            .background(colors.subtle),
        contentAlignment = Alignment.TopCenter,
    ) {
        // 底部升起的种类柔光（零离屏模糊开销）
        Canvas(modifier = Modifier.fillMaxSize()) {
            val radius = maxOf(size.width * 0.65f, 80f)
            drawRect(
                brush = Brush.radialGradient(
                    colorStops = arrayOf(
                        0f to kindPal.glowPrimary.copy(alpha = if (colors.isDark) 0.36f else 0.48f),
                        0.55f to kindPal.glowSecondary.copy(alpha = if (colors.isDark) 0.14f else 0.20f),
                        1f to Color.Transparent,
                    ),
                    center = Offset(size.width * 0.5f, size.height * 1.05f),
                    radius = radius,
                ),
            )
        }

        // 不同种类的平放页面草图
        when (kind) {
            ArtifactKind.CANVAS -> {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 14.dp, start = 10.dp, end = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
                ) {
                    repeat(3) { idx ->
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .height(84.dp)
                                .clip(RoundedCornerShape(5.dp))
                                .background(pageBg)
                                .border(0.5.dp, colors.line, RoundedCornerShape(5.dp))
                                .padding(6.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Box(
                                Modifier
                                    .fillMaxWidth(0.75f)
                                    .height(4.dp)
                                    .clip(CircleShape)
                                    .background(kindPal.color.copy(alpha = 0.78f)),
                            )
                            if (idx != 2) {
                                Box(
                                    Modifier
                                        .fillMaxWidth()
                                        .height(if (idx == 0) 20.dp else 14.dp)
                                        .clip(RoundedCornerShape(3.dp))
                                        .background(kindPal.tint),
                                )
                            }
                            Box(Modifier.fillMaxWidth().height(3.dp).clip(CircleShape).background(lineColor))
                            Box(Modifier.fillMaxWidth(0.7f).height(3.dp).clip(CircleShape).background(lineColor))
                        }
                    }
                }
            }
            ArtifactKind.SLIDES -> {
                Column(
                    modifier = Modifier
                        .padding(top = 20.dp, start = 12.dp, end = 12.dp)
                        .fillMaxWidth()
                        .height(84.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(pageBg)
                        .border(0.5.dp, colors.line, RoundedCornerShape(6.dp))
                        .padding(9.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Box(
                        Modifier
                            .fillMaxWidth(0.58f)
                            .height(6.dp)
                            .clip(CircleShape)
                            .background(kindPal.color.copy(alpha = 0.80f)),
                    )
                    Box(Modifier.fillMaxWidth(0.42f).height(4.dp).clip(CircleShape).background(lineColor))
                    Spacer(Modifier.weight(1f))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(32.dp),
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalAlignment = Alignment.Bottom,
                    ) {
                        val heights = listOf(0.42f, 0.72f, 0.56f, 1.0f, 0.64f)
                        heights.forEachIndexed { idx, h ->
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxHeight(h)
                                    .clip(RoundedCornerShape(topStart = 2.dp, topEnd = 2.dp))
                                    .background(kindPal.color.copy(alpha = if (idx == 3) 0.85f else 0.45f)),
                            )
                        }
                    }
                }
            }
            ArtifactKind.DOCUMENT -> {
                Column(
                    modifier = Modifier
                        .padding(top = 14.dp)
                        .width(104.dp)
                        .height(104.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(pageBg)
                        .border(0.5.dp, colors.line, RoundedCornerShape(6.dp))
                        .padding(9.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Box(
                        Modifier
                            .fillMaxWidth(0.62f)
                            .height(6.dp)
                            .clip(CircleShape)
                            .background(kindPal.color.copy(alpha = 0.82f)),
                    )
                    Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(lineColor))
                    Box(Modifier.fillMaxWidth(0.88f).height(4.dp).clip(CircleShape).background(lineColor))
                    Box(Modifier.fillMaxWidth(0.72f).height(4.dp).clip(CircleShape).background(lineColor))
                    Spacer(Modifier.height(2.dp))
                    Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(lineColor))
                    Box(Modifier.fillMaxWidth(0.82f).height(4.dp).clip(CircleShape).background(lineColor))
                }
            }
            ArtifactKind.WEB -> {
                Column(
                    modifier = Modifier
                        .padding(top = 14.dp)
                        .width(108.dp)
                        .height(104.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(pageBg)
                        .border(0.5.dp, colors.line, RoundedCornerShape(6.dp))
                        .padding(8.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                        repeat(3) {
                            Box(Modifier.size(4.dp).clip(CircleShape).background(strongColor))
                        }
                    }
                    Box(
                        Modifier
                            .fillMaxWidth(0.60f)
                            .height(5.dp)
                            .clip(CircleShape)
                            .background(kindPal.color.copy(alpha = 0.82f)),
                    )
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .height(28.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(kindPal.tint),
                    )
                    Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(lineColor))
                    Box(Modifier.fillMaxWidth(0.75f).height(4.dp).clip(CircleShape).background(lineColor))
                }
            }
            ArtifactKind.SHEET -> {
                Column(
                    modifier = Modifier
                        .padding(top = 14.dp)
                        .width(108.dp)
                        .height(104.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(pageBg)
                        .border(0.5.dp, colors.line, RoundedCornerShape(6.dp))
                        .padding(7.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .height(14.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(kindPal.tint),
                    )
                    repeat(4) { rowIdx ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Box(
                                Modifier
                                    .weight(1f)
                                    .height(12.dp)
                                    .clip(RoundedCornerShape(2.dp))
                                    .background(if (rowIdx == 0) kindPal.color.copy(alpha = 0.25f) else lineColor),
                            )
                            Box(
                                Modifier
                                    .weight(1f)
                                    .height(12.dp)
                                    .clip(RoundedCornerShape(2.dp))
                                    .background(lineColor),
                            )
                            Box(
                                Modifier
                                    .weight(1f)
                                    .height(12.dp)
                                    .clip(RoundedCornerShape(2.dp))
                                    .background(lineColor),
                            )
                        }
                    }
                }
            }
            ArtifactKind.DIAGRAM -> {
                Box(
                    modifier = Modifier
                        .padding(top = 14.dp)
                        .width(114.dp)
                        .height(100.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(pageBg)
                        .border(0.5.dp, colors.line, RoundedCornerShape(6.dp))
                        .padding(8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Canvas(modifier = Modifier.fillMaxSize()) {
                        val w = size.width
                        val h = size.height
                        val stroke = androidx.compose.ui.graphics.drawscope.Stroke(width = 1.4f)
                        val edgeColor = strongColor
                        val accent = kindPal.color
                        val tint = kindPal.tint
                        // Top rounded node
                        drawRoundRect(
                            color = tint,
                            topLeft = Offset(w * 0.28f, h * 0.04f),
                            size = androidx.compose.ui.geometry.Size(w * 0.44f, h * 0.22f),
                            cornerRadius = androidx.compose.ui.geometry.CornerRadius(6f, 6f),
                        )
                        drawRoundRect(
                            color = accent.copy(alpha = 0.8f),
                            topLeft = Offset(w * 0.28f, h * 0.04f),
                            size = androidx.compose.ui.geometry.Size(w * 0.44f, h * 0.22f),
                            cornerRadius = androidx.compose.ui.geometry.CornerRadius(6f, 6f),
                            style = stroke,
                        )
                        // Center connector down to diamond
                        drawLine(edgeColor, Offset(w * 0.5f, h * 0.26f), Offset(w * 0.5f, h * 0.37f), strokeWidth = 1.4f)
                        // Decision diamond
                        val diamond = androidx.compose.ui.graphics.Path().apply {
                            moveTo(w * 0.5f, h * 0.37f)
                            lineTo(w * 0.66f, h * 0.51f)
                            lineTo(w * 0.5f, h * 0.65f)
                            lineTo(w * 0.34f, h * 0.51f)
                            close()
                        }
                        drawPath(diamond, color = pageBg)
                        drawPath(diamond, color = accent.copy(alpha = 0.85f), style = stroke)
                        // Branch connectors to bottom two nodes
                        drawLine(edgeColor, Offset(w * 0.34f, h * 0.51f), Offset(w * 0.22f, h * 0.51f), strokeWidth = 1.4f)
                        drawLine(edgeColor, Offset(w * 0.22f, h * 0.51f), Offset(w * 0.22f, h * 0.74f), strokeWidth = 1.4f)
                        drawLine(edgeColor, Offset(w * 0.66f, h * 0.51f), Offset(w * 0.78f, h * 0.51f), strokeWidth = 1.4f)
                        drawLine(edgeColor, Offset(w * 0.78f, h * 0.51f), Offset(w * 0.78f, h * 0.74f), strokeWidth = 1.4f)
                        // Two bottom nodes
                        drawRoundRect(
                            color = lineColor,
                            topLeft = Offset(w * 0.04f, h * 0.74f),
                            size = androidx.compose.ui.geometry.Size(w * 0.36f, h * 0.22f),
                            cornerRadius = androidx.compose.ui.geometry.CornerRadius(5f, 5f),
                        )
                        drawRoundRect(
                            color = tint,
                            topLeft = Offset(w * 0.60f, h * 0.74f),
                            size = androidx.compose.ui.geometry.Size(w * 0.36f, h * 0.22f),
                            cornerRadius = androidx.compose.ui.geometry.CornerRadius(5f, 5f),
                        )
                        drawRoundRect(
                            color = accent.copy(alpha = 0.75f),
                            topLeft = Offset(w * 0.60f, h * 0.74f),
                            size = androidx.compose.ui.geometry.Size(w * 0.36f, h * 0.22f),
                            cornerRadius = androidx.compose.ui.geometry.CornerRadius(5f, 5f),
                            style = stroke,
                        )
                    }
                }
            }
            ArtifactKind.UNKNOWN -> {
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(
                        icon = YuyuIcon.Artifacts,
                        size = 24.dp,
                        tint = colors.ink3,
                    )
                }
            }
        }

        // Loading diagonal shimmer sweep locked to the shared 30 fps draw-phase clock
        if (shimmering) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val t = quantizedCyclePhase(elapsedMs = shimmerTimeMs.value, periodMs = 1500L, range = 1f)
                val shimmerPhase = -0.5f + 2f * t
                val cx = size.width * shimmerPhase
                val band = size.width * 0.45f
                val light = Color.White.copy(alpha = if (colors.isDark) 0.12f else 0.72f)
                drawRect(
                    brush = Brush.linearGradient(
                        colors = listOf(Color.Transparent, light, Color.Transparent),
                        start = Offset(cx - band, 0f),
                        end = Offset(cx + band, size.height),
                    ),
                )
            }
        }

        // 左上角状态标签（正在写入优先于 This session）
        if (writing) {
            Row(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(7.dp)
                    .clip(CircleShape)
                    .background(colors.card)
                    .border(0.5.dp, colors.line, CircleShape)
                    .padding(horizontal = 7.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                DotMatrix(size = 9.dp)
                Text(
                    text = YuyuStrings.t("Writing…"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = colors.att,
                )
            }
        } else if (thisSession) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(7.dp)
                    .clip(CircleShape)
                    .background(colors.card)
                    .border(0.5.dp, colors.line, CircleShape)
                    .padding(horizontal = 7.dp, vertical = 3.dp),
            ) {
                Text(
                    text = YuyuStrings.t("This session"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = colors.primaryInk,
                )
            }
        }
    }
}

/** 首次加载态 2 列草图光带骨架网格。 */
@Composable
private fun ArtifactSkeletonGrid() {
    val colors = Palette.colors
    val kinds = listOf(
        ArtifactKind.WEB,
        ArtifactKind.DOCUMENT,
        ArtifactKind.SLIDES,
        ArtifactKind.CANVAS,
        ArtifactKind.WEB,
        ArtifactKind.DOCUMENT,
    )
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        kinds.chunked(2).forEach { pair ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                pair.forEach { kind ->
                    val shape = RoundedCornerShape(16.dp)
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .clip(shape)
                            .background(colors.card)
                            .border(0.5.dp, colors.line, shape)
                            .padding(11.dp),
                    ) {
                        Box(
                            Modifier
                                .fillMaxWidth(0.7f)
                                .height(12.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(colors.subtle),
                        )
                        Spacer(Modifier.height(6.dp))
                        Box(
                            Modifier
                                .fillMaxWidth(0.45f)
                                .height(9.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(colors.subtle),
                        )
                        Spacer(Modifier.height(10.dp))
                        ArtifactCardPreviewPanel(
                            kind = kind,
                            writing = false,
                            thisSession = false,
                            shimmering = true,
                        )
                    }
                }
            }
        }
    }
}

/** Artifacts 空库状态引导（1:1 复刻 iOS ArtifactsEmpty）。 */
@Composable
private fun ArtifactsEmptyGuide(onNavigate: (AppRoute) -> Unit) {
    val colors = Palette.colors
    val entries = listOf(
        Triple(
            ArtifactKind.DOCUMENT,
            YuyuStrings.t("A write-up, spec or notes, exports to Word"),
            YuyuStrings.t("Make a document artifact: "),
        ),
        Triple(
            ArtifactKind.SLIDES,
            YuyuStrings.t("A deck to present, exports to PowerPoint"),
            YuyuStrings.t("Make a slide deck artifact: "),
        ),
        Triple(
            ArtifactKind.SHEET,
            YuyuStrings.t("A spreadsheet workbook, exports to Excel or CSV"),
            YuyuStrings.t("Make a spreadsheet artifact: "),
        ),
        Triple(
            ArtifactKind.DIAGRAM,
            YuyuStrings.t("A flowchart, swimlanes or architecture map"),
            YuyuStrings.t("Make a diagram artifact: "),
        ),
        Triple(
            ArtifactKind.WEB,
            YuyuStrings.t("A web page you can open and share"),
            YuyuStrings.t("Make a web page artifact: "),
        ),
        Triple(
            ArtifactKind.CANVAS,
            YuyuStrings.t("Screens and flows side by side"),
            YuyuStrings.t("Make a canvas artifact: "),
        ),
    )

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp, bottom = 20.dp),
    ) {
        Column(modifier = Modifier.padding(horizontal = 20.dp)) {
            Text(text = YuyuStrings.t("No artifacts yet"), style = YuyuType.hello, color = colors.ink)
            Spacer(Modifier.height(6.dp))
            Text(
                text = YuyuStrings.t("Documents, slide decks, pages and canvases the agents made, in every project, show here."),
                style = YuyuType.facts,
                color = colors.ink2,
            )
        }
        Spacer(Modifier.height(16.dp))
        YuyuSectionHeader(title = YuyuStrings.t("Ask an agent for one"))
        YuyuCard(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
            cornerRadius = 18.dp,
            padding = PaddingValues(0.dp),
        ) {
            entries.forEachIndexed { idx, (kind, subtitle, draft) ->
                val pal = artifactKindPalette(kind)
                if (idx > 0) {
                    HorizontalDivider(
                        color = colors.line,
                        thickness = 0.5.dp,
                        modifier = Modifier.padding(start = 64.dp),
                    )
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onNavigate(AppRoute.NewSession(NewSessionTarget(draft = draft))) }
                        .padding(horizontal = 12.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(RoundedCornerShape(11.dp))
                            .background(pal.tint),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = pal.tileIcon, size = 20.dp, tint = pal.color)
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = artifactKindShortName(kind),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                        )
                        Text(
                            text = subtitle,
                            style = YuyuType.facts,
                            color = colors.ink3,
                            maxLines = 2,
                        )
                    }
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                }
            }
        }
        Text(
            text = YuyuStrings.t("Or ask in any session. Agents make artifacts as they work; there is no blank one to start by hand."),
            style = YuyuType.facts,
            color = colors.ink3,
            modifier = Modifier.padding(horizontal = 24.dp, vertical = 10.dp),
        )
        YuyuButton(
            text = YuyuStrings.t("New session"),
            icon = YuyuIcon.NewSession,
            onClick = { onNavigate(AppRoute.NewSession()) },
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 6.dp),
        )
    }
}

@Composable
private fun ArtifactFilterChip(
    label: String,
    selected: Boolean,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val bg = when {
        selected && danger -> colors.dangerTint
        selected -> colors.inkFill
        else -> colors.subtle
    }
    val fg = when {
        selected && danger -> colors.dangerStrong
        selected -> colors.onFill
        else -> colors.ink2
    }
    Box(
        modifier = Modifier
            .height(32.dp)
            .clip(CircleShape)
            .background(bg)
            .clickable(onClick = onClick)
            .padding(horizontal = 13.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = YuyuType.buttonSmall.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium),
            color = fg,
            maxLines = 1,
        )
    }
}

@Composable
private fun RoundToolIconButton(
    icon: YuyuIcon,
    active: Boolean,
    contentDescription: String,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .size(34.dp)
            .clip(CircleShape)
            .background(if (active) colors.inkFill else colors.subtle)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        YuyuIconView(
            icon = icon,
            size = 17.dp,
            tint = if (active) colors.onFill else colors.ink2,
            contentDescription = contentDescription,
        )
    }
}

@Composable
private fun SheetCheckRow(
    icon: YuyuIcon,
    title: String,
    checked: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(icon = icon, size = 18.dp, tint = colors.iconInk)
        Text(
            text = title,
            style = YuyuType.rowTitle,
            color = colors.ink,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (checked) {
            YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
        }
    }
}

@Composable
private fun SheetActionRow(
    icon: YuyuIcon,
    title: String,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 46.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        YuyuIconView(
            icon = icon,
            size = 18.dp,
            tint = if (danger) colors.dangerStrong else colors.iconInk,
        )
        Text(
            text = title,
            style = YuyuType.rowTitle,
            color = if (danger) colors.dangerStrong else colors.ink,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
