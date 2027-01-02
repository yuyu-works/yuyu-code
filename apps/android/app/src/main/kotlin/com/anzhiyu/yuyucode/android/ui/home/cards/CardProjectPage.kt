package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.*
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.android.ui.home.*
import com.anzhiyu.yuyucode.android.ui.newsession.newSessionStartingAgentId
import com.anzhiyu.yuyucode.android.ui.newsession.resolveNewSessionAgentId
import com.anzhiyu.yuyucode.android.ui.projects.*
import com.anzhiyu.yuyucode.kit.client.gitStatus
import com.anzhiyu.yuyucode.kit.model.*
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.launch

@Composable
internal fun ProjectListRoute(
    app: AppModel,
    host: HostModel,
    initialPath: String?,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    if (!homeCardsEnabled()) {
        ProjectPageScreen(app, host, initialPath, onBack, onNavigate)
        return
    }
    var path by rememberSaveable(host.id, initialPath) { mutableStateOf(initialPath) }
    key(host.id, path) {
        val projectId = "${host.id}/$path"
        val dispatch = rememberDispatchedRows(app, activeProjectId = projectId)
        var batchKey by rememberSaveable { mutableStateOf<String?>(null) }
        val keep = rememberSaveableStateHolder()
        val work = dispatch.byProject[projectId].orEmpty()
        val close = { batchKey = null }
        BackHandler(batchKey != null, onBack = close)
        AnimatedContent(
            targetState = batchKey,
            transitionSpec = {
                val direction = if (targetState == null) -1 else 1
                slideInHorizontally { it * direction } togetherWith slideOutHorizontally { -it * direction }
            },
            label = "Project work",
        ) { key ->
            keep.SaveableStateProvider(key ?: "project") {
                if (key == null) {
                    CardProjectPage(
                        app, host, path, onBack, onNavigate, onSwitch = { path = it }, dispatch = dispatch,
                        onBatch = { batchKey = it.key },
                    )
                } else {
                    val row = work.firstOrNull { it.bot?.key == key }
                    val owner = row?.bot
                    if (row == null || owner == null || row.project == null) {
                        LaunchedEffect(key) { close() }
                    } else {
                        CardBotChatsPage(
                            app, owner.host, owner.bot.id, onNavigate, close, dispatched = true, index = dispatch, batch = row.project,
                        )
                    }
                }
            }
        }
    }
}

private enum class ProjectMenu { More, Sort, Filter, Bots, Pin, Switch, Import, Edit, Archive, Remove, BatchArchive }
internal enum class RowFilter(val label: String) {
    All("All"), Waiting("Needs you"), Running("Running"), Unread("Unread"), Worktrees("Worktrees");

    fun matches(node: HomeNode, questions: Questions): Boolean = when (this) {
        All -> true
        Waiting -> questions.forNode(node).isNotEmpty()
        Running -> node.cardRunning(questions.forNode(node).isNotEmpty())
        Unread -> node.isUnread
        Worktrees -> node.session?.worktree?.isLive == true
    }
}

@Composable
private fun CardProjectPage(
    app: AppModel,
    host: HostModel,
    path: String?,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onSwitch: (String?) -> Unit,
    dispatch: CardWorkIndex,
    onBatch: (HomeBotItem) -> Unit,
) {
    val language = LocalLanguageVersion.current
    val scope = rememberCoroutineScope()
    // A delayed removal must not close a different project after an in-place switch.
    val screenActive = remember(host, path) { AtomicBoolean(true) }
    DisposableEffect(screenActive) {
        onDispose { screenActive.set(false) }
    }
    val hosts by app.state.collectSliceAsState { it.hosts }
    val showComputerPlace by app.state.collectSliceAsState { it.showsComputerPinPlace() }
    val state by host.state.collectAsState()
    val questions = dispatch.questions
    val online = state.effectiveLinkVisual() == HostLinkVisual.Online
    val projects = remember(host, state) { HomeProject.rowsForHost(host, state) }
    val project = path?.let { p -> state.projects.find { it.path == p } }
    val item = projects.find { it.project?.path == path } ?: HomeProject(host, state, project, emptyList())
    val missing = path != null && (project == null || project.missing)
    val pinSpec = remember(path, project, state.noProject, showComputerPlace, state.supportsSidebarPins) {
        if (project == null && path != null) null else buildPinMenuSpec(
            kind = if (path == null) PinTargetKind.NO_PROJECT else PinTargetKind.PROJECT,
            isPinned = item.isPinned, rawScope = item.pinScope,
            showComputerPlace = showComputerPlace, hostSupportsSidebarPins = state.supportsSidebarPins,
        )
    }
    fun pinProject(place: PinPlace?) {
        if (pinSpec != null && host.isOnline) {
            PinActionRunner.pinProject(app, host, path, place, showComputerPlace, alwaysShowToast = true)
        }
    }
    val now = listClock()
    var git by remember { mutableStateOf<GitStatus?>(null) }
    LaunchedEffect(online, path) {
        if (path != null && online) git = runCatchingActive { host.client.gitStatus(path) }.getOrNull()
    }
    LaunchedEffect(online, state.hostSettingsLoaded) {
        if (online && !state.hostSettingsLoaded) host.refreshHostSettings()
    }
    val agent = remember(
        state.agents, state.defaultAgentId, state.defaultAgentUnset, state.lastUsedAgentId, state.disabledAgentIds,
    ) {
        resolveNewSessionAgentId(state.agents.menuAgents(), state.newSessionStartingAgentId(), disabledAgentIds = state.disabledAgentIds)
    }
    val waiting = remember(item.nodes, online) {
        if (!online) emptyList() else item.nodes.mapNotNull { node ->
            node.asker()?.let { AskTarget(host, it.id, it.updatedAt, it.permissionCount) }
        }
    }
    LaunchedEffect(waiting, state.onlineEpoch) {
        if (waiting.isNotEmpty()) app.requests.refreshSessionAsks(waiting)
    }
    var elsewhere = 0
    for (other in hosts) {
        val count by other.state.collectSliceAsState(host.id, path) { snapshot ->
            val local = if (snapshot.id == host.id) snapshot.cachedPermissionCount(path, path == null) else 0
            (snapshot.cachedPermissionCount() - local).coerceAtLeast(0)
        }
        elsewhere += count
    }

    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf(RowFilter.All) }
    var menu by remember { mutableStateOf<ProjectMenu?>(null) }
    var selecting by rememberSaveable { mutableStateOf(false) }
    var selected by rememberSaveable { mutableStateOf(listOf<String>()) }
    var expanded by rememberSaveable { mutableStateOf(listOf<String>()) }
    var expandedSettled by rememberSaveable { mutableStateOf(false) }
    var showRecord by rememberSaveable { mutableStateOf(false) }
    val swipe = remember { mutableStateOf<String?>(null) }
    val work = dispatch.byProject[item.id].orEmpty()
    val activeBots = remember(work) {
        work.filter { it.bot != null && (it.waiting > 0 || it.running > 0) }
            .sortedByDescending { it.node.updatedAt }.groupBy { it.bot?.key }
    }
    val grouped = !selecting && query.isBlank() && filter == RowFilter.All
    val workRows = remember(dispatch, item.id, grouped) {
        (if (grouped) dispatch.projectRows(item) else work).associateBy { it.node.stableListKey }
    }
    val rows = remember(item, dispatch, workRows) { dispatch.projectNodes(item) + workRows.values.map { it.node } }
    // A search finds the workflows in the record as well.
    val recorded = remember(host, state, item) { item.history.map { HomeNode(host, state, task = it) } }
    val sections = remember(rows, recorded, workRows, questions, item.currentSessionSort, project, state.noProject, query, filter, now) {
        val visible = (if (query.isBlank()) rows else rows + recorded).filter { node ->
            node.matches(query) && filter.matches(node, questions)
        }.distinctBy { it.stableListKey }
        val groups = ProjectSessionOrder.groups(
            visible, item.currentSessionSort,
            if (project == null) state.noProject?.sessionOrder else project.sessionOrder,
            state.noProject?.pinnedSessionSort ?: SessionSort.PIN, state.noProject?.pinnedSessionOrder,
            nowMillis = now,
        )
        sessionListSections(groups.flatMap { group ->
            group.items.map { node ->
                val row = workRows[node.stableListKey]
                val waiting = row?.let { it.waiting > 0 } ?: questions.forNode(node).isNotEmpty()
                val running = row?.let { it.running > 0 } ?: node.cardRunning(waiting)
                SessionListEntry(node, group.kind, waiting, running)
            }
        })
    }
    val resolvedExpansion = remember(sections, expanded, expandedSettled, query) {
        SectionExpansionState(expanded, expandedSettled).resolveDefault(
            sections = sections.keys.toList(),
            searching = query.isNotBlank(),
        )
    }
    SideEffect {
        if (resolvedExpansion.expanded != expanded) expanded = resolvedExpansion.expanded
        if (resolvedExpansion.settled != expandedSettled) expandedSettled = resolvedExpansion.settled
    }
    val chosen = remember(selected, sections) {
        val ids = selected.toSet()
        sections.values.flatten().filter { it.stableListKey in ids }
    }
    fun select(enabled: Boolean) {
        selecting = enabled
        selected = emptyList()
        swipe.value = null
        menu = null
    }
    BackHandler(enabled = selecting) { select(false) }
    fun panel(kind: SessionPanelKind) {
        val sid = item.panelSession?.id
        if (sid != null) onNavigate(AppRoute.SessionPanel(SessionRef(host.id, sid), kind))
        else if (path != null && (kind == SessionPanelKind.Files || kind == SessionPanelKind.Changes)) {
            onNavigate(AppRoute.ProjectPanel(host.id, path, kind))
        }
    }
    val scroll = rememberLazyListState()
    LaunchedEffect(scroll.isScrollInProgress) { if (scroll.isScrollInProgress) swipe.value = null }
    CardListPage {
        CardListHeader(
            title = if (selecting) YuyuStrings.tf("%lld selected", chosen.size) else item.displayName,
            subtitle = listOfNotNull(state.name, git?.head?.branch).joinToString(" · "),
            onBack = { if (selecting) select(false) else onBack() },
            waitingElsewhere = elsewhere,
            onTitle = if (selecting) null else ({ menu = ProjectMenu.Switch }),
            titleMenu = {
                DropdownMenu(menu == ProjectMenu.Switch, { menu = null }) {
                    projects.forEach { choice ->
                        val target = choice.project?.path
                        val label = if (target != null && projects.count { it.displayName == choice.displayName } > 1)
                            choice.displayName + " · " + shortenPath(target) else choice.displayName
                        ListMenuItem(label, checked = target == path) { menu = null; onSwitch(target) }
                    }
                    if (project != null) ListMenuItem(YuyuStrings.t("Edit project…"), online) { menu = ProjectMenu.Edit }
                }
            },
        ) {
            if (selecting) CardListButton(YuyuStrings.t("Done")) { select(false) }
            else {
                CardListButton(YuyuStrings.t("More"), icon = YuyuIcon.More) { menu = ProjectMenu.More }
                DropdownMenu(
                    menu == ProjectMenu.More || menu == ProjectMenu.Sort || menu == ProjectMenu.Filter || menu == ProjectMenu.Bots,
                    { menu = null },
                ) {
                    when (menu) {
                        ProjectMenu.Bots -> activeBots.values.forEach { sessions ->
                            val owner = sessions.first().bot ?: return@forEach
                            ListMenuItem(owner.bot.name) {
                                menu = null
                                onNavigate(AppRoute.BotPage(owner.host.id, owner.bot.id))
                            }
                            sessions.forEach { row ->
                                ListMenuItem(row.title) { menu = null; onNavigate(row.route) }
                            }
                        }
                        ProjectMenu.Sort -> {
                            for (sort in listOf(SessionSort.ACTIVITY, SessionSort.CREATED, SessionSort.NAME, SessionSort.CUSTOM)) {
                                ListMenuItem(sessionSortLabel(sort), online, item.currentSessionSort == sort) {
                                    menu = null
                                    scope.launch {
                                        ProjectRpcActions.setProjectSessionSort(host, path, sort)
                                            .onFailure { host.reportActionError(it.message) }
                                    }
                                }
                            }
                        }
                        ProjectMenu.Filter -> RowFilter.entries.forEach { value ->
                            ListMenuItem(YuyuStrings.t(value.label), checked = filter == value) {
                                menu = null
                                filter = value
                            }
                        }
                        else -> {
                            ListMenuItem(YuyuStrings.t("Select"), online && sections.isNotEmpty()) { select(true) }
                            ListMenuItem(YuyuStrings.t("Sort by"), online) { menu = ProjectMenu.Sort }
                            ListMenuItem(YuyuStrings.t("Filter")) { menu = ProjectMenu.Filter }
                            if (activeBots.isNotEmpty()) {
                                ListMenuItem(YuyuStrings.t("Active Bots")) { menu = ProjectMenu.Bots }
                            }
                            if (item.panelSession != null) {
                                ListMenuItem(YuyuStrings.t("Artifacts"), online) { menu = null; panel(SessionPanelKind.Artifacts) }
                            }
                            if (pinSpec != null) PinMenuDropdownEntry(
                                spec = pinSpec, enabled = online, onDismissParent = { menu = null },
                                onOpenPlaces = { menu = ProjectMenu.Pin },
                                onPickPlace = ::pinProject, onUnpin = { pinProject(null) },
                            )
                            if (project != null) {
                                ListMenuItem(YuyuStrings.t("Import sessions…"), online && !missing) { menu = ProjectMenu.Import }
                                if (git?.repo != null || project.isRepository) {
                                    ListMenuItem(YuyuStrings.t("Worktree settings…"), online) {
                                        menu = null
                                        onNavigate(AppRoute.ProjectWorktreeSettings(host.id, project.path))
                                    }
                                }
                                if (git?.repo != null || project.isRepository || ProjectRemoval.sessions(host, project.path).any { it.worktree != null }) {
                                    ListMenuItem(YuyuStrings.t("Worktrees"), online) {
                                        menu = null
                                        onNavigate(AppRoute.ProjectWorktrees(host.id, project.path))
                                    }
                                }
                                ListMenuItem(YuyuStrings.t("Edit project…"), online) { menu = ProjectMenu.Edit }
                                ListMenuItem(YuyuStrings.t("Archive project…"), online) { menu = ProjectMenu.Archive }
                                ListMenuItem(YuyuStrings.t("Remove project…"), online) { menu = ProjectMenu.Remove }
                            }
                        }
                    }
                }
                if (menu == ProjectMenu.Pin && online && pinSpec is PinMenuSpec.Places) {
                    PinPlacesDropdownMenu(
                        expanded = true, spec = pinSpec, hostName = state.name, onDismiss = { menu = null },
                        onPickPlace = ::pinProject, onUnpin = { pinProject(null) },
                    )
                }
            }
        }
        if (!online) ListMessage(YuyuStrings.tf("%@ is offline · Read-only until reconnected", state.name))
        if (missing) ListMessage(YuyuStrings.t("This project is gone"))
        LazyColumn(
            state = scroll,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            cardInsetItem(key = "tools") {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val canBrowse = online && !missing && (path != null || item.panelSession != null)
                    ProjectShortcut(YuyuIcon.Folder, "Files", canBrowse) { panel(SessionPanelKind.Files) }
                    ProjectShortcut(YuyuIcon.Branch, "Changes", canBrowse) { panel(SessionPanelKind.Changes) }
                    ProjectShortcut(YuyuIcon.Terminal, "Terminal", online && !missing && item.panelSession != null) {
                        panel(SessionPanelKind.Terminal)
                    }
                    ProjectShortcut(YuyuIcon.Routines, "Routines", online) { onNavigate(AppRoute.Routines(host.id)) }
                }
            }
            cardInsetItem(key = "search") {
                CardSearch(query, YuyuStrings.tf("Search ^[%lld session](inflect: true)", dispatch.homeSessionCount(item))) { query = it }
            }
            if (filter != RowFilter.All) cardInsetItem(key = "filter") {
                CardListButton(YuyuStrings.t(filter.label) + " ×") { filter = RowFilter.All }
            }
            if (sections.isEmpty()) cardInsetItem(key = "empty") {
                ListMessage(YuyuStrings.t(if (rows.isEmpty()) "No sessions yet" else "No matching sessions"))
            }
            cardSections(
                sections, resolvedExpansion.expanded,
                { expanded = it; expandedSettled = true }, query.isNotBlank(), { it.stableListKey },
                batchStates = { node ->
                    workRows[node.stableListKey]?.batch.orEmpty().map { row ->
                        when {
                            row.waiting > 0 -> HomeListState.WAIT
                            row.running > 0 -> HomeListState.RUN
                            row.fresh -> HomeListState.NEW
                            else -> HomeListState.READ
                        }
                    }
                },
            ) { node ->
                val id = node.stableListKey
                val entry = workRows[id]
                val owner = entry?.bot
                if (entry != null && owner != null && entry.batch.isNotEmpty()) {
                    CardListInset { WorkBatchRow(owner, entry, now) { onBatch(owner) } }
                } else CardSessionRow(
                    app, node, questions.forNode(node), now, onNavigate, swipe, showComputerPlace, bot = owner?.bot,
                    chosen = if (selecting) id in selected else null,
                    onSelect = { selected = if (id in selected) selected - id else selected + id },
                )
            }
            if (item.history.isNotEmpty() && query.isBlank() && !selecting) cardInsetItem(key = "workflow-record") {
                SectionLabel(YuyuStrings.t("Stopped and finished workflows"), item.history.size, expanded = false) {
                    showRecord = true
                }
            }
            if (item.archivedCount > 0 && query.isBlank() && !selecting) cardInsetItem(key = "archived") {
                SectionLabel(YuyuStrings.t("Archived sessions"), item.archivedCount, expanded = false) {
                    onNavigate(AppRoute.ArchivedSessions(host.id, path, noProject = path == null))
                }
            }
        }
        if (selecting) {
            Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                CardListButton(YuyuStrings.t("Select all")) {
                    selected = sections.values.flatten().map { it.stableListKey }
                }
                CardListButton(YuyuStrings.t("Archive"), online && chosen.isNotEmpty()) { menu = ProjectMenu.BatchArchive }
            }
        } else if (path == null || project != null) {
            CardComposeButton(
                project?.let { YuyuStrings.tf("New session in %@", it.name) } ?: YuyuStrings.t("New session"),
                agent, online && !missing,
            ) {
                onNavigate(AppRoute.NewSession(NewSessionTarget(host.id, path, noProject = path == null)))
            }
        }
    }
    if (showRecord) WorkflowRecordSheet(
        item, onDismiss = { showRecord = false },
        onOpen = {
            showRecord = false
            onNavigate(AppRoute.Task(TaskRef(host.id, it.id)))
        },
    )
    val dismiss = { menu = null }
    if (online && project != null) when (menu) {
        ProjectMenu.Import -> ImportSessionsSheet(
            host = host, project = project, onDismiss = dismiss,
            onImported = { app.showToast(YuyuStrings.tf("Imported %d sessions", it)) },
        )
        ProjectMenu.Edit -> EditProjectSheet(
            host = host, project = project, onDismiss = dismiss,
            isParentPageStillShowing = screenActive::get, onRemoved = onBack,
        )
        ProjectMenu.Archive -> ArchiveProjectConfirmDialog(
            app = app, host = host, project = project, onDismiss = dismiss, onArchived = onBack,
        )
        ProjectMenu.Remove -> ProjectRemovalDialog(
            host = host, project = project, onDismiss = dismiss,
            isOriginStillShowing = screenActive::get, onRemoved = onBack,
        )
        else -> Unit
    }
    if (menu == ProjectMenu.BatchArchive) {
        ListConfirmDialog(
            YuyuStrings.tf("%lld selected", chosen.size),
            YuyuStrings.t("Archiving all stops what the sub-sessions are running, and Undo does not bring it back."),
            YuyuStrings.t("Archive"), online && chosen.isNotEmpty(), dismiss,
        ) {
            val targets = chosen
            targets.forEach { node ->
                node.session?.let { host.archiveSession(it.id, cascadeChildren = true, showUndoToast = false) }
                node.task?.let { host.archiveTask(it.id, showUndoToast = false) }
            }
            app.showToast(YuyuStrings.t("Archived"), actionLabel = YuyuStrings.t("Undo"), onAction = {
                targets.forEach { node ->
                    val restoreScope = if (node.pinnedAt == null) null
                        else node.session?.pinScope ?: node.task?.pinScope ?: PinScope.GLOBAL
                    node.session?.let { host.unarchiveSession(it.id, restorePinScope = restoreScope, scratch = it.scratch) }
                    node.task?.let { host.unarchiveTask(it.id, restorePinScope = restoreScope) }
                }
            })
            select(false)
        }
    }
}

@Composable
private fun RowScope.ProjectShortcut(icon: YuyuIcon, label: String, enabled: Boolean, action: () -> Unit) {
    Column(
        Modifier.weight(1f).clip(RoundedCornerShape(18.dp)).background(Palette.colors.card)
            .clickable(enabled, role = Role.Button, onClick = action).alpha(if (enabled) 1f else 0.45f)
            .heightIn(min = 66.dp).padding(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        YuyuIconView(icon, size = 21.dp, tint = Palette.colors.ink)
        Text(YuyuStrings.t(label), color = Palette.colors.ink2, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}
