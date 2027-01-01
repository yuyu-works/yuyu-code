package com.anzhiyu.yuyucode.android.ui.search
import com.anzhiyu.yuyucode.android.ui.common.findCaseInsensitiveMatchSpans
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostManagePage
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.YouSubPage
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.WorkflowSegmentedRing
import com.anzhiyu.yuyucode.android.ui.home.cards.homeCardsEnabled
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.home.formatRelativeClock
import com.anzhiyu.yuyucode.android.ui.home.isWaitingUser
import com.anzhiyu.yuyucode.android.ui.artifacts.artifactKindShortName
import com.anzhiyu.yuyucode.android.ui.home.projectDisplayName
import com.anzhiyu.yuyucode.android.ui.home.toSegmentStates
import com.anzhiyu.yuyucode.android.ui.workflow.conversationRoute
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.client.searchConversations
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.ArtifactSummary
import com.anzhiyu.yuyucode.kit.model.ConversationHit
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.SearchIndexing
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.util.Locale

// ============================================================================
// 全站搜索数据模型与设置索引（1:1 复刻 iOS SearchView.swift & SettingsIndex.swift）
// ============================================================================

/** 搜索类别筛选胶囊。 */
private enum class SearchScope {
    All,
    Sessions,
    Conversations,
    Artifacts,
    Routines,
    Projects,
    Settings,
}

/** 对话全文检索命中项（带主机与对应会话摘要）。 */
private data class ScopedConversationHit(
    val host: HostModel,
    val hostName: String,
    val hit: ConversationHit,
    val session: SessionSummary?,
)

/** 跨主机 Artifact 搜索条目。 */
private data class ScopedArtifact(
    val host: HostModel,
    val hostName: String,
    val artifact: ArtifactSummary,
)

/** 跨主机 Routine 搜索条目。 */
private data class ScopedRoutine(
    val host: HostModel,
    val hostName: String,
    val routine: Routine,
)

/** 跨主机项目条目。 */
private data class ScopedProject(
    val host: HostModel,
    val hostName: String,
    val project: Project,
    val sessionCount: Int,
)

/** 跨主机工作条目（普通会话或 Workflow 任务）。 */
private sealed interface ScopedWork {
    val host: HostModel
    val hostName: String
    val updatedAt: Double
    val key: String

    data class SessionItem(
        override val host: HostModel,
        override val hostName: String,
        val hostState: HostUiState,
        val session: SessionSummary,
    ) : ScopedWork {
        override val updatedAt: Double get() = session.updatedAt
        override val key: String get() = "s/${host.id}/${session.id}"
    }

    data class TaskItem(
        override val host: HostModel,
        override val hostName: String,
        val hostState: HostUiState,
        val task: TaskSummary,
    ) : ScopedWork {
        override val updatedAt: Double get() = task.updatedAt
        override val key: String get() = "t/${host.id}/${task.id}"
    }
}

/** 本地设置搜索索引项。 */
private data class SettingIndexEntry(
    val id: String,
    val title: String,
    val subtitle: String,
    val keywords: List<String>,
    val icon: YuyuIcon,
    val route: AppRoute,
)

/** 最近搜索历史持久化辅助类。 */
private object SearchHistoryStore {
    private const val PREF_NAME = "kettu_search_history"
    private const val KEY_ITEMS = "recent_queries"
    private const val MAX_ITEMS = 8

    fun load(context: Context): List<String> {
        val raw = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .getString(KEY_ITEMS, "") ?: ""
        if (raw.isBlank()) return emptyList()
        return raw.split("\u001F").map { it.trim() }.filter { it.isNotEmpty() }.take(MAX_ITEMS)
    }

    fun record(context: Context, query: String): List<String> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return load(context)
        val updated = (listOf(trimmed) + load(context).filterNot { it.equals(trimmed, ignoreCase = true) })
            .take(MAX_ITEMS)
        save(context, updated)
        return updated
    }

    fun remove(context: Context, query: String): List<String> {
        val updated = load(context).filterNot { it.equals(query, ignoreCase = true) }
        save(context, updated)
        return updated
    }

    fun clear(context: Context): List<String> {
        save(context, emptyList())
        return emptyList()
    }

    private fun save(context: Context, items: List<String>) {
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_ITEMS, items.joinToString("\u001F"))
            .apply()
    }
}

/**
 * 全站搜索屏幕（1:1 复刻 iOS SearchView.swift）。
 * - 顶部自动聚焦圆角搜索栏、清空与取消返回
 * - 最近搜索历史芯片 + 快捷入口 + 最近打开会话
 * - 输入防抖 250ms 后并发查询所有在线主机的会话全文检索，并实时匹配 Sessions / Tasks / Artifacts / Routines / Projects / Settings
 * - 暖琥珀色命中高亮与横滑分类筛选胶囊
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SearchScreen(
    app: AppModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val context = LocalContext.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val focusRequester = remember { FocusRequester() }

    var query by remember { mutableStateOf("") }
    var scopeFilter by remember { mutableStateOf(SearchScope.All) }
    var recentQueries by remember { mutableStateOf(SearchHistoryStore.load(context)) }

    // 采集全部主机快照，供本地实时匹配与多主机并发远程检索使用
    val hostStates = ui.hosts.associate { host -> host.id to host.state.collectAsState().value }
    val onlineHosts = remember(ui.hosts, hostStates) {
        ui.hosts.filter { hostStates[it.id]?.linkVisual == HostLinkVisual.Online }
    }
    val offlineHostNames = remember(ui.hosts, hostStates) {
        ui.hosts.mapNotNull { host ->
            val st = hostStates[host.id]
            if (st != null && st.linkVisual != HostLinkVisual.Online) st.name else null
        }
    }
    val multipleHosts = ui.hosts.size > 1

    // 异步拉取各在线主机的 Artifacts 与 Routines 用于本地即时筛选
    val hostArtifacts = remember { mutableStateMapOf<String, List<ArtifactSummary>>() }
    val hostRoutines = remember { mutableStateMapOf<String, List<Routine>>() }
    LaunchedEffect(onlineHosts.map { it.id }) {
        coroutineScope {
            onlineHosts.forEach { host ->
                async {
                    runCatching { host.client.artifacts(deleted = false) }
                        .onSuccess { hostArtifacts[host.id] = it }
                }
                async {
                    runCatching { host.client.routines().routines }
                        .onSuccess { hostRoutines[host.id] = it }
                }
            }
        }
    }

    // 远程全文对话检索状态（250ms 防抖，至少 2 个字符触发）
    var searchingRemote by remember { mutableStateOf(false) }
    var remoteHits by remember { mutableStateOf<List<ScopedConversationHit>>(emptyList()) }
    var indexingProgress by remember { mutableStateOf<SearchIndexing?>(null) }

    val trimmedQuery = query.trim()

    LaunchedEffect(Unit) {
        delay(80L)
        runCatching { focusRequester.requestFocus() }
    }

    LaunchedEffect(trimmedQuery, onlineHosts.map { it.id }) {
        if (trimmedQuery.length < 2) {
            remoteHits = emptyList()
            indexingProgress = null
            searchingRemote = false
            return@LaunchedEffect
        }
        searchingRemote = true
        delay(250L)
        val results = coroutineScope {
            onlineHosts.map { host ->
                async {
                    val hostName = hostStates[host.id]?.name ?: host.knownHost.name
                    val sessionById = hostStates[host.id]?.sessions?.associateBy { it.id }.orEmpty()
                    runCatching { host.client.searchConversations(trimmedQuery) }
                        .getOrNull()
                        ?.let { resp ->
                            val mapped = resp.hits.map { hit ->
                                ScopedConversationHit(
                                    host = host,
                                    hostName = hostName,
                                    hit = hit,
                                    session = sessionById[hit.sessionId],
                                )
                            }
                            mapped to resp.indexing
                        }
                }
            }.awaitAll().filterNotNull()
        }
        remoteHits = results.flatMap { it.first }
        indexingProgress = results.mapNotNull { it.second }.firstOrNull()
        searchingRemote = false
    }

    // 构造全量本地设置索引（包含本机设置 + 每台电脑管理入口）
    val showHomeLists = homeCardsEnabled()
    val settingsIndex = remember(ui.hosts, hostStates, langVersion, showHomeLists) {
        buildSettingsIndex(ui.hosts, hostStates, showHomeLists)
    }

    // 最近打开会话（空查询时展示）
    val recentSessions = remember(ui.hosts, hostStates) {
        LazyListKeyUtils.deduplicateByKey(
            ui.hosts.flatMap { host ->
                val st = hostStates[host.id] ?: return@flatMap emptyList()
                st.visibleSessions
                    .map { ScopedWork.SessionItem(host, st.name, st, it) }
            }.sortedByDescending { it.updatedAt },
        ) { it.key }.take(6)
    }

    // 关键词匹配（按空格拆词，所有词都命中即匹配）
    val tokens = remember(trimmedQuery) {
        trimmedQuery.lowercase().split(Regex("""\s+""")).filter { it.isNotEmpty() }
    }

    val matchedWork = remember(tokens, ui.hosts, hostStates) {
        if (tokens.isEmpty()) return@remember emptyList()
        buildList {
            ui.hosts.forEach { host ->
                val st = hostStates[host.id] ?: return@forEach
                st.sessions
                    .filter { it.prepared == null && !st.isSessionArchived(it.id) }
                    .forEach { s ->
                        val hay = listOfNotNull(
                            s.title,
                            s.description,
                            s.branch,
                            s.agentId,
                            if (s.scratch) "scratch no project" else st.projectDisplayName(s.projectPath),
                            s.projectPath,
                            st.name,
                        ).joinToString(" ").lowercase()
                        if (tokens.all { it in hay }) {
                            add(ScopedWork.SessionItem(host, st.name, st, s))
                        }
                    }
                st.tasks
                    .filter { it.archivedAt == null }
                    .forEach { t ->
                        val hay = listOfNotNull(
                            t.title,
                            t.workflowName,
                            t.branch,
                            st.projectDisplayName(t.projectPath),
                            t.projectPath,
                            st.name,
                        ).joinToString(" ").lowercase()
                        if (tokens.all { it in hay }) {
                            add(ScopedWork.TaskItem(host, st.name, st, t))
                        }
                    }
            }
        }.sortedByDescending { it.updatedAt }
    }

    val matchedArtifacts = remember(tokens, ui.hosts, hostStates, hostArtifacts.toMap()) {
        if (tokens.isEmpty()) return@remember emptyList()
        buildList {
            ui.hosts.forEach { host ->
                val st = hostStates[host.id]
                val hostName = st?.name ?: host.knownHost.name
                hostArtifacts[host.id].orEmpty().forEach { art ->
                    val hay = listOf(art.title, art.project, art.kind.rawValue, hostName).joinToString(" ").lowercase()
                    if (tokens.all { it in hay }) {
                        add(ScopedArtifact(host, hostName, art))
                    }
                }
            }
        }.sortedByDescending { it.artifact.updatedAt }
    }

    val matchedRoutines = remember(tokens, ui.hosts, hostStates, hostRoutines.toMap()) {
        if (tokens.isEmpty()) return@remember emptyList()
        buildList {
            ui.hosts.forEach { host ->
                val st = hostStates[host.id]
                val hostName = st?.name ?: host.knownHost.name
                hostRoutines[host.id].orEmpty().forEach { r ->
                    val hay = listOfNotNull(r.name, r.prompt, r.agentId, r.projectPath, hostName)
                        .joinToString(" ")
                        .lowercase()
                    if (tokens.all { it in hay }) {
                        add(ScopedRoutine(host, hostName, r))
                    }
                }
            }
        }.sortedByDescending { it.routine.updatedAt }
    }

    val matchedProjects = remember(tokens, ui.hosts, hostStates) {
        if (tokens.isEmpty()) return@remember emptyList()
        buildList {
            ui.hosts.forEach { host ->
                val st = hostStates[host.id] ?: return@forEach
                st.projects.filterNot { it.missing }.forEach { project ->
                    val hay = listOf(project.name, project.path, st.name).joinToString(" ").lowercase()
                    if (tokens.all { it in hay }) {
                        val count = st.activeUserSessions.count { !it.scratch && it.projectPath == project.path }
                        add(ScopedProject(host, st.name, project, count))
                    }
                }
            }
        }.sortedByDescending { it.project.lastOpenedAt }
    }

    val matchedSettings = remember(tokens, settingsIndex) {
        if (tokens.isEmpty()) return@remember emptyList()
        settingsIndex.filter { item ->
            val hay = (listOf(item.title, item.subtitle) + item.keywords).joinToString(" ").lowercase()
            tokens.all { it in hay }
        }
    }

    fun openRoute(route: AppRoute) {
        if (trimmedQuery.isNotEmpty()) {
            recentQueries = SearchHistoryStore.record(context, trimmedQuery)
        }
        keyboard?.hide()
        onNavigate(route)
    }

    val totalCount = matchedWork.size + remoteHits.size + matchedArtifacts.size +
        matchedRoutines.size + matchedProjects.size + matchedSettings.size

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .topSafeInsetPadding()
            .navigationBarsPadding(),
    ) {
        // 顶部圆角搜索输入栏 + 取消返回
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .height(42.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.subtle)
                    .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Search, size = 18.dp, tint = colors.ink3)
                Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (query.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("Search sessions, messages, projects, settings…"),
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
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(
                            onSearch = {
                                if (trimmedQuery.isNotEmpty()) {
                                    recentQueries = SearchHistoryStore.record(context, trimmedQuery)
                                }
                                keyboard?.hide()
                            },
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .focusRequester(focusRequester),
                    )
                }
                if (searchingRemote) {
                    DotMatrix(
                        size = 15.dp,
                        color = colors.ink3,
                    )
                } else if (query.isNotEmpty()) {
                    Box(
                        modifier = Modifier
                            .size(24.dp)
                            .clip(CircleShape)
                            .background(colors.lineSubtle)
                            .clickable { query = "" },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Close, size = 13.dp, tint = colors.ink2)
                    }
                }
            }
            Text(
                text = YuyuStrings.t("Cancel"),
                style = YuyuType.button,
                color = colors.control,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable {
                        keyboard?.hide()
                        onBack()
                    }
                    .padding(horizontal = 6.dp, vertical = 8.dp),
            )
        }

        // 有查询词时显示顶部分类横滑筛选胶囊
        if (trimmedQuery.isNotEmpty()) {
            val scopes = listOf(
                Triple(SearchScope.All, YuyuStrings.t("All"), totalCount),
                Triple(SearchScope.Sessions, YuyuStrings.t("Sessions"), matchedWork.size),
                Triple(SearchScope.Conversations, YuyuStrings.t("Conversations"), remoteHits.size),
                Triple(SearchScope.Artifacts, YuyuStrings.t("Artifacts"), matchedArtifacts.size),
                Triple(SearchScope.Routines, YuyuStrings.t("Routines"), matchedRoutines.size),
                Triple(SearchScope.Projects, YuyuStrings.t("Projects"), matchedProjects.size),
                Triple(SearchScope.Settings, YuyuStrings.t("Settings"), matchedSettings.size),
            )
            LazyRow(
                modifier = Modifier.fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(scopes, key = { it.first.name }) { (scope, label, count) ->
                    val selected = scopeFilter == scope
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(if (selected) colors.inkFill else colors.subtle)
                            .clickable { scopeFilter = scope }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Text(
                            text = label,
                            style = YuyuType.pill,
                            color = if (selected) colors.onFill else colors.ink2,
                        )
                        if (count > 0) {
                            Text(
                                text = count.toString(),
                                style = YuyuType.tag,
                                color = if (selected) colors.onFill.copy(alpha = 0.78f) else colors.ink3,
                            )
                        }
                    }
                }
            }
            Spacer(Modifier.height(4.dp))
        }

        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

        // 搜索内容区
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = 8.dp, bottom = 32.dp),
        ) {
            if (trimmedQuery.isEmpty()) {
                // 最近搜索历史芯片
                if (recentQueries.isNotEmpty()) {
                    item(key = "history_header") {
                        YuyuSectionHeader(
                            title = YuyuStrings.t("Recent searches"),
                            trailing = {
                                Text(
                                    text = YuyuStrings.t("Clear"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .clickable { recentQueries = SearchHistoryStore.clear(context) }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                )
                            },
                        )
                    }
                    item(key = "history_chips") {
                        FlowRow(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 4.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            recentQueries.forEach { term ->
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(colors.subtle)
                                        .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
                                        .clickable { query = term }
                                        .padding(start = 11.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.History, size = 13.dp, tint = colors.ink3)
                                    Text(
                                        text = term,
                                        style = YuyuType.pill,
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Box(
                                        modifier = Modifier
                                            .size(18.dp)
                                            .clip(CircleShape)
                                            .clickable { recentQueries = SearchHistoryStore.remove(context, term) },
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        YuyuIconView(icon = YuyuIcon.Close, size = 11.dp, tint = colors.faint)
                                    }
                                }
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                    }
                }

                // 快捷跳转动作
                item(key = "quick_actions_header") {
                    YuyuSectionHeader(title = YuyuStrings.t("Quick actions"))
                }
                item(key = "quick_actions_row") {
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val quickActions = listOf(
                            Triple(
                                YuyuStrings.t("New session"),
                                YuyuIcon.NewSession,
                                AppRoute.NewSession(NewSessionTarget(hostId = ui.hostFilter)),
                            ),
                            Triple(YuyuStrings.t("Overview"), YuyuIcon.Overview, AppRoute.Overview),
                            Triple(YuyuStrings.t("Computers"), YuyuIcon.Computer, AppRoute.Hosts),
                            Triple(YuyuStrings.t("Settings"), YuyuIcon.Settings, AppRoute.You),
                        )
                        items(quickActions, key = { it.first }) { (label, icon, route) ->
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(colors.card)
                                    .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                                    .clickable { openRoute(route) }
                                    .padding(horizontal = 12.dp, vertical = 9.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                YuyuIconView(icon = icon, size = 15.dp, tint = colors.ink2)
                                Text(text = label, style = YuyuType.buttonSmall, color = colors.ink)
                            }
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                }

                // 最近活跃会话
                if (recentSessions.isNotEmpty()) {
                    item(key = "recent_header") {
                        YuyuSectionHeader(title = YuyuStrings.t("Recent"))
                    }
                    items(recentSessions, key = { "recent/${it.key}" }) { item ->
                        SearchWorkRow(
                            item = item,
                            query = "",
                            showHost = multipleHosts,
                            onClick = { openRoute(app.conversationRoute(item.host, item.session)) },
                        )
                    }
                }
            } else {
                // 索引构建中提示条
                val idx = indexingProgress
                if (idx != null && idx.total > 0 && idx.done < idx.total) {
                    item(key = "indexing_notice") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 6.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(colors.subtle)
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            DotMatrix(
                                size = 13.dp,
                                color = colors.ink3,
                            )
                            Text(
                                text = YuyuStrings.tf("Indexing conversations (%lld/%lld)…", idx.done, idx.total),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                        }
                    }
                }

                // 1. Sessions & Tasks
                val showSessions = scopeFilter == SearchScope.All || scopeFilter == SearchScope.Sessions
                if (showSessions && matchedWork.isNotEmpty()) {
                    val displayed = LazyListKeyUtils.deduplicateByKey(
                        if (scopeFilter == SearchScope.All) matchedWork.take(8) else matchedWork,
                    ) { it.key }
                    item(key = "sec_sessions") {
                        YuyuSectionHeader(
                            title = YuyuStrings.t("Sessions"),
                            count = matchedWork.size,
                            trailing = if (scopeFilter == SearchScope.All && matchedWork.size > 8) {
                                {
                                    Text(
                                        text = YuyuStrings.t("See all"),
                                        style = YuyuType.facts,
                                        color = colors.control,
                                        modifier = Modifier.clickable { scopeFilter = SearchScope.Sessions },
                                    )
                                }
                            } else {
                                null
                            },
                        )
                    }
                    items(displayed, key = { "match/${it.key}" }) { item ->
                        SearchWorkRow(
                            item = item,
                            query = trimmedQuery,
                            showHost = multipleHosts,
                            onClick = {
                                when (item) {
                                    is ScopedWork.SessionItem ->
                                        openRoute(app.conversationRoute(item.host, item.session))
                                    is ScopedWork.TaskItem ->
                                        openRoute(AppRoute.Task(TaskRef(item.host.id, item.task.id)))
                                }
                            },
                        )
                    }
                }

                // 2. Conversations（远程全文检索结果）
                val showConvs = scopeFilter == SearchScope.All || scopeFilter == SearchScope.Conversations
                if (showConvs && remoteHits.isNotEmpty()) {
                    val displayed = LazyListKeyUtils.deduplicateByKey(
                        if (scopeFilter == SearchScope.All) remoteHits.take(10) else remoteHits,
                    ) { "hit/${it.host.id}/${it.hit.sessionId}/${it.hit.entryId}/${it.hit.pos}" }
                    item(key = "sec_conversations") {
                        YuyuSectionHeader(
                            title = YuyuStrings.t("Conversations"),
                            count = remoteHits.size,
                            trailing = if (scopeFilter == SearchScope.All && remoteHits.size > 10) {
                                {
                                    Text(
                                        text = YuyuStrings.t("See all"),
                                        style = YuyuType.facts,
                                        color = colors.control,
                                        modifier = Modifier.clickable { scopeFilter = SearchScope.Conversations },
                                    )
                                }
                            } else {
                                null
                            },
                        )
                    }
                    items(
                        displayed,
                        key = { "hit/${it.host.id}/${it.hit.sessionId}/${it.hit.entryId}/${it.hit.pos}" },
                    ) { item ->
                        ConversationHitRow(
                            item = item,
                            query = trimmedQuery,
                            showHost = multipleHosts,
                            onClick = {
                                val summary = hostStates[item.host.id]?.session(item.hit.sessionId)
                                    ?: item.host.state.value.session(item.hit.sessionId)
                                openRoute(
                                    resolveSearchSessionRoute(
                                        host = item.host,
                                        sessionId = item.hit.sessionId,
                                        session = summary,
                                        conversationRoute = { h, s -> app.conversationRoute(h, s) },
                                    ),
                                )
                            },
                        )
                    }
                }

                // 3. Artifacts
                val showArtifacts = scopeFilter == SearchScope.All || scopeFilter == SearchScope.Artifacts
                if (showArtifacts && matchedArtifacts.isNotEmpty()) {
                    val displayed = LazyListKeyUtils.deduplicateByKey(
                        if (scopeFilter == SearchScope.All) matchedArtifacts.take(6) else matchedArtifacts,
                    ) { "art/${it.host.id}/${it.artifact.id}" }
                    item(key = "sec_artifacts") {
                        YuyuSectionHeader(title = YuyuStrings.t("Artifacts"), count = matchedArtifacts.size)
                    }
                    items(displayed, key = { "art/${it.host.id}/${it.artifact.id}" }) { item ->
                        SearchArtifactRow(
                            item = item,
                            query = trimmedQuery,
                            showHost = multipleHosts,
                            onClick = { openRoute(AppRoute.Artifact(item.host.id, item.artifact.id)) },
                        )
                    }
                }

                // 4. Routines
                val showRoutines = scopeFilter == SearchScope.All || scopeFilter == SearchScope.Routines
                if (showRoutines && matchedRoutines.isNotEmpty()) {
                    val displayed = LazyListKeyUtils.deduplicateByKey(
                        if (scopeFilter == SearchScope.All) matchedRoutines.take(6) else matchedRoutines,
                    ) { "rtn/${it.host.id}/${it.routine.id}" }
                    item(key = "sec_routines") {
                        YuyuSectionHeader(title = YuyuStrings.t("Routines"), count = matchedRoutines.size)
                    }
                    items(displayed, key = { "rtn/${it.host.id}/${it.routine.id}" }) { item ->
                        SearchRoutineRow(
                            item = item,
                            query = trimmedQuery,
                            showHost = multipleHosts,
                            onClick = { openRoute(AppRoute.RoutineDetail(item.host.id, item.routine.id)) },
                        )
                    }
                }

                // 5. Projects
                val showProjects = scopeFilter == SearchScope.All || scopeFilter == SearchScope.Projects
                if (showProjects && matchedProjects.isNotEmpty()) {
                    val displayed = LazyListKeyUtils.deduplicateByKey(
                        if (scopeFilter == SearchScope.All) matchedProjects.take(6) else matchedProjects,
                    ) { "prj/${it.host.id}/${it.project.path}" }
                    item(key = "sec_projects") {
                        YuyuSectionHeader(title = YuyuStrings.t("Projects"), count = matchedProjects.size)
                    }
                    items(displayed, key = { "prj/${it.host.id}/${it.project.path}" }) { item ->
                        SearchProjectRow(
                            item = item,
                            query = trimmedQuery,
                            showHost = multipleHosts,
                            onClick = { openRoute(AppRoute.Project(item.host.id, item.project.path)) },
                        )
                    }
                }

                // 6. Settings
                val showSettings = scopeFilter == SearchScope.All || scopeFilter == SearchScope.Settings
                if (showSettings && matchedSettings.isNotEmpty()) {
                    val displayed = LazyListKeyUtils.deduplicateByKey(
                        if (scopeFilter == SearchScope.All) matchedSettings.take(6) else matchedSettings,
                    ) { it.id }
                    item(key = "sec_settings") {
                        YuyuSectionHeader(title = YuyuStrings.t("Settings"), count = matchedSettings.size)
                    }
                    items(displayed, key = { "set/${it.id}" }) { entry ->
                        SearchSettingRow(
                            entry = entry,
                            query = trimmedQuery,
                            onClick = { openRoute(entry.route) },
                        )
                    }
                }

                // 无命中空状态
                val visibleCount = when (scopeFilter) {
                    SearchScope.All -> totalCount
                    SearchScope.Sessions -> matchedWork.size
                    SearchScope.Conversations -> remoteHits.size
                    SearchScope.Artifacts -> matchedArtifacts.size
                    SearchScope.Routines -> matchedRoutines.size
                    SearchScope.Projects -> matchedProjects.size
                    SearchScope.Settings -> matchedSettings.size
                }
                if (visibleCount == 0 && !searchingRemote) {
                    item(key = "empty_search") {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 32.dp, vertical = 48.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Search, size = 30.dp, tint = colors.faint)
                            Text(
                                text = YuyuStrings.tf("No results for \"%@\"", trimmedQuery),
                                style = YuyuType.rowTitle,
                                color = colors.ink2,
                            )
                            if (trimmedQuery.length < 2) {
                                Text(
                                    text = YuyuStrings.t("Type at least 2 characters to search conversation messages."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }
            }

            // 离线电脑说明（不阻断搜索）
            if (offlineHostNames.isNotEmpty()) {
                item(key = "offline_footer") {
                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                        backgroundColor = colors.subtle,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.WifiOff, size = 15.dp, tint = colors.ink3)
                            Text(
                                text = YuyuStrings.tf(
                                    "Offline computers are not searched: %@",
                                    offlineHostNames.joinToString(", "),
                                ),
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

// ============================================================================
// 搜索结果行组件
// ============================================================================

@Composable
private fun SearchWorkRow(
    item: ScopedWork,
    query: String,
    showHost: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        when (item) {
            is ScopedWork.SessionItem -> {
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(RoundedCornerShape(9.dp))
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    AgentMark(agentId = item.session.agentId, size = 20.dp)
                }
            }
            is ScopedWork.TaskItem -> {
                Box(
                    modifier = Modifier.size(34.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    WorkflowSegmentedRing(steps = item.task.toSegmentStates(), size = 28.dp, strokeWidth = 3.dp)
                }
            }
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            val title = when (item) {
                is ScopedWork.SessionItem -> item.session.displayTitle
                is ScopedWork.TaskItem -> item.task.title
            }
            Text(
                text = buildHighlightedText(title, query, colors.searchMark),
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val meta = when (item) {
                is ScopedWork.SessionItem -> buildList {
                    if (showHost) add(item.hostName)
                    add(
                        if (item.session.scratch) YuyuStrings.t("No project")
                        else item.hostState.projectDisplayName(item.session.projectPath),
                    )
                    item.session.branch?.takeIf { it.isNotBlank() }?.let { add(it) }
                }.joinToString(" · ")
                is ScopedWork.TaskItem -> buildList {
                    if (showHost) add(item.hostName)
                    add(item.task.workflowName)
                    add(item.hostState.projectDisplayName(item.task.projectPath))
                }.joinToString(" · ")
            }
            Text(
                text = buildHighlightedText(meta, query, colors.searchMark),
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = formatRelativeClock(item.updatedAt),
                style = YuyuType.tag,
                color = colors.faint,
            )
            val waiting = when (item) {
                is ScopedWork.SessionItem -> item.session.isWaitingUser
                is ScopedWork.TaskItem -> item.task.needsYou
            }
            if (waiting) {
                AttentionDot(size = 6.dp)
            }
        }
    }
}

@Composable
private fun ConversationHitRow(
    item: ScopedConversationHit,
    query: String,
    showHost: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .padding(top = 2.dp)
                .size(30.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            if (item.session != null) {
                AgentMark(agentId = item.session.agentId, size = 18.dp)
            } else {
                YuyuIconView(
                    icon = if (item.hit.role == ConversationHit.Role.USER) YuyuIcon.User else YuyuIcon.Message,
                    size = 15.dp,
                    tint = colors.ink2,
                )
            }
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = item.session?.displayTitle ?: YuyuStrings.t("Conversation"),
                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                val matchCount = item.hit.matches ?: 0
                if (matchCount > 1) {
                    YuyuTag(
                        text = YuyuStrings.tf("%lld matches", matchCount),
                        color = colors.ink2,
                        background = colors.subtle,
                    )
                }
            }
            Text(
                text = buildHighlightedText(item.hit.snippet.replace('\n', ' ').trim(), query, colors.searchMark),
                style = YuyuType.facts,
                color = colors.ink2,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            val roleLabel = if (item.hit.role == ConversationHit.Role.USER) {
                YuyuStrings.t("You")
            } else {
                YuyuStrings.t("Agent")
            }
            val footer = if (showHost) "$roleLabel · ${item.hostName}" else roleLabel
            Text(text = footer, style = YuyuType.tag, color = colors.faint)
        }
    }
}

@Composable
private fun SearchArtifactRow(
    item: ScopedArtifact,
    query: String,
    showHost: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val icon = when (item.artifact.kind) {
        ArtifactKind.DOCUMENT -> YuyuIcon.Doc
        ArtifactKind.SLIDES -> YuyuIcon.Slides
        ArtifactKind.SHEET -> YuyuIcon.Table
        ArtifactKind.DIAGRAM -> YuyuIcon.Flowchart
        ArtifactKind.CANVAS -> YuyuIcon.Layers
        ArtifactKind.WEB -> YuyuIcon.Globe
        ArtifactKind.UNKNOWN -> YuyuIcon.Artifacts
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = icon, size = 18.dp, tint = colors.ink2)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = buildHighlightedText(item.artifact.title.ifBlank { YuyuStrings.t("Untitled artifact") }, query, colors.searchMark),
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val sub = buildList {
                add(artifactKindShortName(item.artifact.kind))
                if (showHost) add(item.hostName)
                add("v${item.artifact.version}")
                if (item.artifact.project.isNotBlank()) add(item.artifact.project.substringAfterLast('/'))
            }.joinToString(" · ")
            Text(text = sub, style = YuyuType.facts, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.faint)
    }
}

@Composable
private fun SearchRoutineRow(
    item: ScopedRoutine,
    query: String,
    showHost: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val locale = if (YuyuStrings.isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Routines, size = 18.dp, tint = colors.ink2)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = buildHighlightedText(item.routine.name, query, colors.searchMark),
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val sub = buildList {
                if (showHost) add(item.hostName)
                add(item.routine.schedule.describe(locale))
            }.joinToString(" · ")
            Text(text = sub, style = YuyuType.facts, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.faint)
    }
}

@Composable
private fun SearchProjectRow(
    item: ScopedProject,
    query: String,
    showHost: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            ProjectIconMark(
                icon = item.project.icon,
                size = 18.dp,
                defaultTint = colors.folder,
                iconDefaultTint = colors.iconInk,
            )
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = buildHighlightedText(item.project.name, query, colors.searchMark),
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val sub = buildList {
                if (showHost) add(item.hostName)
                add(item.project.path)
            }.joinToString(" · ")
            Text(
                text = buildHighlightedText(sub, query, colors.searchMark),
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (item.sessionCount > 0) {
            Text(text = item.sessionCount.toString(), style = YuyuType.facts, color = colors.faint)
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.faint)
    }
}

@Composable
private fun SearchSettingRow(
    entry: SettingIndexEntry,
    query: String,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = entry.icon, size = 18.dp, tint = colors.ink2)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = buildHighlightedText(entry.title, query, colors.searchMark),
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = buildHighlightedText(entry.subtitle, query, colors.searchMark),
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.faint)
    }
}

// ============================================================================
// 命中高亮与全量设置索引构建
// ============================================================================

/** 将文本中所有匹配关键词的片段以暖琥珀底色高亮。 */
internal fun buildHighlightedText(
    text: String,
    query: String,
    highlightColor: Color,
): AnnotatedString {
    val tokens = query.trim().split(Regex("""\s+""")).filter { it.isNotEmpty() }
    if (tokens.isEmpty() || text.isEmpty()) return AnnotatedString(text)
    val spans = findCaseInsensitiveMatchSpans(text, tokens, Locale.getDefault())
    if (spans.isEmpty()) return AnnotatedString(text)
    return buildAnnotatedString {
        append(text)
        val style = SpanStyle(
            background = highlightColor,
            fontWeight = FontWeight.SemiBold,
        )
        for (span in spans) {
            addStyle(
                style = style,
                start = span.start,
                end = span.end,
            )
        }
    }
}

private fun buildSettingsIndex(
    hosts: List<HostModel>,
    hostStates: Map<String, HostUiState>,
    showHomeLists: Boolean,
): List<SettingIndexEntry> = buildList {
    // 手机本机设置页索引
    add(
        SettingIndexEntry(
            id = "set/account",
            title = YuyuStrings.t("Account"),
            subtitle = YuyuStrings.t("You › Sign in, profile and plan"),
            keywords = listOf("account", "sign in", "login", "profile", "email", "账号", "登录"),
            icon = YuyuIcon.User,
            route = AppRoute.YouPage(YouSubPage.Account),
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/voice",
            title = if (YuyuStrings.isChinese()) "语音输入" else "Voice input",
            subtitle = if (YuyuStrings.isChinese()) "我 › 系统识别和火山引擎" else "You › System recognition and Volcengine",
            keywords = listOf("voice", "dictation", "speech", "microphone", "volcengine", "doubao", "语音", "麦克风", "火山", "豆包"),
            icon = YuyuIcon.Mic,
            route = AppRoute.YouPage(YouSubPage.VoiceInput),
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/appearance",
            title = YuyuStrings.t("Appearance"),
            subtitle = YuyuStrings.t("You › Theme, dark mode and text size"),
            keywords = listOf("appearance", "theme", "dark", "light", "font", "text size", "外观", "深色", "字号"),
            icon = YuyuIcon.Appearance,
            route = AppRoute.YouPage(YouSubPage.Appearance),
        ),
    )
    if (showHomeLists) add(
        SettingIndexEntry(
            id = "set/home-sessions",
            title = YuyuStrings.t("Sessions on Home"),
            subtitle = YuyuStrings.t("Show at most") + " · " + YuyuStrings.t("Show when shortened"),
            keywords = listOf("appearance", "home", "sessions", "bot", "project", "外观", "首页", "会话", "项目", "收短", "展开"),
            icon = YuyuIcon.Appearance,
            route = AppRoute.YouPage(YouSubPage.Appearance),
        ),
    )
    if (YuyuBrand.PICKS_APP_ICON) add(
        SettingIndexEntry(
            id = "set/appicon",
            title = YuyuStrings.t("App icon"),
            subtitle = YuyuStrings.t("You › Choose Kettu icon style"),
            keywords = listOf("app icon", "launcher", "icon", "图标"),
            icon = YuyuIcon.Apps,
            route = AppRoute.YouPage(YouSubPage.AppIcon),
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/notifications",
            title = YuyuStrings.t("Notifications"),
            subtitle = YuyuStrings.t("You › Lock screen alerts and sound"),
            keywords = listOf("notifications", "alerts", "push", "sound", "通知", "提醒"),
            icon = YuyuIcon.Bell,
            route = AppRoute.YouPage(YouSubPage.Notifications),
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/language",
            title = YuyuStrings.t("Language"),
            subtitle = YuyuStrings.t("You › English, 简体中文 or System"),
            keywords = listOf("language", "locale", "chinese", "english", "语言", "中文", "英文"),
            icon = YuyuIcon.Language,
            route = AppRoute.Language,
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/security",
            title = YuyuStrings.t("Security"),
            subtitle = YuyuStrings.t("You › App lock, biometrics and approvals"),
            keywords = listOf("security", "lock", "biometric", "face", "fingerprint", "privacy", "安全", "锁定", "指纹"),
            icon = YuyuIcon.Shield,
            route = AppRoute.YouPage(YouSubPage.Security),
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/connection",
            title = YuyuStrings.t("Connection"),
            subtitle = YuyuStrings.t("You › Relay, local mode and network"),
            keywords = listOf("connection", "relay", "network", "local", "连接", "中继", "局域网"),
            icon = YuyuIcon.Relay,
            route = AppRoute.YouPage(YouSubPage.Connection),
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/storage",
            title = YuyuStrings.t("Storage"),
            subtitle = YuyuStrings.t("You › Offline cache and local copies"),
            keywords = listOf("storage", "cache", "clear", "disk", "存储", "缓存"),
            icon = YuyuIcon.Database,
            route = AppRoute.YouPage(YouSubPage.Storage),
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/computers",
            title = YuyuStrings.t("Computers"),
            subtitle = YuyuStrings.t("Paired computers and connection status"),
            keywords = listOf("computers", "hosts", "devices", "mac", "linux", "windows", "电脑", "主机"),
            icon = YuyuIcon.Computer,
            route = AppRoute.Hosts,
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/add_computer",
            title = YuyuStrings.t("Add a computer"),
            subtitle = YuyuStrings.t("Pair a new computer by code or link"),
            keywords = listOf("add computer", "pair", "qr", "link", "添加电脑", "配对"),
            icon = YuyuIcon.Scan,
            route = AppRoute.AddComputer,
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/help",
            title = YuyuStrings.t("Help & feedback"),
            subtitle = YuyuStrings.t("You › Report a problem and documentation"),
            keywords = listOf("help", "feedback", "report", "bug", "support", "帮助", "反馈"),
            icon = YuyuIcon.Help,
            route = AppRoute.YouPage(YouSubPage.Help),
        ),
    )
    add(
        SettingIndexEntry(
            id = "set/about",
            title = YuyuStrings.t("About Kettu"),
            subtitle = YuyuStrings.t("You › Version, licenses and links"),
            keywords = listOf("about", "version", "license", "关于", "版本"),
            icon = YuyuIcon.Info,
            route = AppRoute.YouPage(YouSubPage.About),
        ),
    )

    // 每台电脑下的远程管理设置索引
    hosts.forEach { host ->
        val name = hostStates[host.id]?.name ?: host.knownHost.name
        add(
            SettingIndexEntry(
                id = "host/${host.id}/agents",
                title = YuyuStrings.t("Agents"),
                subtitle = "$name › ${YuyuStrings.t("Manage coding agents")}",
                keywords = listOf("agents", "claude", "codex", "gemini", "opencode", name, "代理"),
                icon = YuyuIcon.Bot,
                route = AppRoute.HostManage(host.id, HostManagePage.Agents),
            ),
        )
        add(
            SettingIndexEntry(
                id = "host/${host.id}/harnesses",
                title = YuyuStrings.t("Harnesses"),
                subtitle = "$name › ${YuyuStrings.t("Install and update CLI tools")}",
                keywords = listOf("harnesses", "install", "cli", name, "安装"),
                icon = YuyuIcon.Package,
                route = AppRoute.HostManage(host.id, HostManagePage.Harnesses),
            ),
        )
        add(
            SettingIndexEntry(
                id = "host/${host.id}/remote",
                title = YuyuStrings.t("Remote access"),
                subtitle = "$name › ${YuyuStrings.t("Paired devices and relay")}",
                keywords = listOf("remote", "access", "devices", name, "远程访问"),
                icon = YuyuIcon.Globe,
                route = AppRoute.HostManage(host.id, HostManagePage.RemoteAccess),
            ),
        )
        add(
            SettingIndexEntry(
                id = "host/${host.id}/memory",
                title = YuyuStrings.t("Memory"),
                subtitle = "$name › ${YuyuStrings.t("Saved project and global facts")}",
                keywords = listOf("memory", "remember", "facts", name, "记忆"),
                icon = YuyuIcon.Memory,
                route = AppRoute.HostManage(host.id, HostManagePage.Memory),
            ),
        )
        add(
            SettingIndexEntry(
                id = "host/${host.id}/market",
                title = YuyuStrings.t("Marketplace"),
                subtitle = "$name › ${YuyuStrings.t("Plugins, skills and workflows")}",
                keywords = listOf("marketplace", "plugins", "workflows", "skills", name, "市场", "插件"),
                icon = YuyuIcon.Marketplace,
                route = AppRoute.Marketplace(host.id, MarketTabKind.Discover),
            ),
        )
        add(
            SettingIndexEntry(
                id = "host/${host.id}/load",
                title = YuyuStrings.t("Computer load"),
                subtitle = "$name › ${YuyuStrings.t("CPU, memory, disk and battery")}",
                keywords = listOf("load", "cpu", "memory", "disk", "battery", name, "负载", "性能"),
                icon = YuyuIcon.Cpu,
                route = AppRoute.HostLoad(host.id),
            ),
        )
        add(
            SettingIndexEntry(
                id = "host/${host.id}/archived",
                title = YuyuStrings.t("Archived sessions"),
                subtitle = "$name › ${YuyuStrings.t("Restore or delete archived work")}",
                keywords = listOf("archived", "restore", name, "已归档"),
                icon = YuyuIcon.Archive,
                route = AppRoute.ArchivedSessions(host.id),
            ),
        )
    }
}

internal fun resolveSearchSessionRoute(
    host: HostModel,
    sessionId: String,
    session: SessionSummary?,
    conversationRoute: (HostModel, SessionSummary) -> AppRoute,
): AppRoute = if (session != null) {
    conversationRoute(host, session)
} else {
    AppRoute.Session(SessionRef(host.id, sessionId))
}
