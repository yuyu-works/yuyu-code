package com.anzhiyu.yuyucode.android.ui.overview

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.RequestAnswerer
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.visibleInboxThreads
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.home.cards.ListMenuItem
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.home.formatShortAgo
import com.anzhiyu.yuyucode.android.ui.requests.rememberGlobalWaitingEntries
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowStopDialog
import com.anzhiyu.yuyucode.android.ui.workflow.conversationRoute
import com.anzhiyu.yuyucode.android.ui.workflow.rememberSource
import com.anzhiyu.yuyucode.android.ui.workflow.session
import com.anzhiyu.yuyucode.kit.client.cancelTask
import com.anzhiyu.yuyucode.kit.model.OverviewBucket as Bucket
import com.anzhiyu.yuyucode.kit.model.OverviewKind

@Composable
internal fun OverviewView(
    app: AppModel,
    onNavigate: (AppRoute) -> Unit,
    onOpenInbox: () -> Unit,
    onBatch: (OverviewAnswerBatch) -> Unit,
    modifier: Modifier = Modifier,
) {
    val ui by app.state.collectAsState()
    val requests by app.requests.state.collectAsState()
    val inbox by app.agentInbox.state.collectAsState()
    val (entries, states) = rememberGlobalWaitingEntries(app)
    val language = LocalLanguageVersion.current
    val allHosts = remember(ui.hosts, states) {
        ui.hosts.mapNotNull { host -> states[host.id]?.let { host to it } }
    }
    val (hosts, filter) = resolveScopedHosts(allHosts, ui.hostFilter) { it.first.id }
    val online = hosts.filter { it.second.linkVisual == HostLinkVisual.Online }
        .map { it.first.id to it.second.connectionEpoch }
    var refresh by remember(filter) { mutableStateOf(0) }
    LaunchedEffect(filter, online, refresh) {
        val scoped = hosts.map { it.first }
        app.agentInbox.loadAll(scoped)
        if (refresh > 0) {
            scoped.filter { it.isOnline }.forEach { it.scheduleRefresh() }
            app.requests.syncRoutineHosts(ui.hosts)
        }
    }
    val projection = remember(allHosts, filter, entries, requests.routinesByHost, inbox, language, overviewAway.awaySinceMs) {
        projectOverview(allHosts, requests, entries, inbox.visibleInboxThreads(states, filter), filter)
    }

    var kind by rememberSaveable { mutableStateOf(OverviewKind.ALL) }
    var opened by rememberSaveable(filter) { mutableStateOf<String?>(null) }
    var step by rememberSaveable(filter) { mutableStateOf<String?>(null) }
    var editing by rememberSaveable(filter) { mutableStateOf(false) }
    var folded by rememberSaveable(filter) { mutableStateOf(listOf<String>()) }
    var expanded by rememberSaveable(filter) { mutableStateOf(listOf<String>()) }
    var selected by remember(filter) { mutableStateOf(setOf<String>()) }
    var stop by remember(filter) { mutableStateOf<List<OverviewWorkItem>>(emptyList()) }
    var failure by remember { mutableStateOf<OverviewFailure?>(null) }
    val groups = remember(projection, kind) { projection.groups(kind) }
    val visible = groups.filterNot { it.id in folded }.flatMap { it.items }
    val checked = visible.filter { it.id in selected }
    val detail = projection.items.firstOrNull { it.id == opened }
    val listState = rememberLazyListState()
    val colors = Palette.colors
    val workflowCancel = rememberWorkflowCancel(app, projection.active, onNavigate)
    LaunchedEffect(filter) { workflowCancel.dismiss() }
    val busy = OverviewActions.busy || workflowCancel.state.inFlightJobId != null

    fun exitEdit() {
        selected = emptySet()
        editing = false
    }
    fun closeDetail() {
        opened = null
        step = null
    }
    fun apply(action: OverviewAction, targets: List<OverviewWorkItem>) {
        if (busy) return
        if (action == OverviewAction.STOP) {
            val candidate = targets.singleOrNull()?.job?.toWorkflowCancelCandidate()
            if (candidate != null && workflowCancel.requestCancel(candidate)) return
            stop = targets.filter { it.canStop }
            return
        }
        OverviewActions.apply(app, action, targets) { failure = it }
        exitEdit()
        if (action == OverviewAction.ARCHIVE) closeDetail()
    }
    BackHandler(enabled = editing || detail != null) {
        if (editing) exitEdit() else closeDetail()
    }
    BackHandler(enabled = stop.isNotEmpty()) { stop = emptyList() }
    BoxWithConstraints(modifier) {
        val split = maxWidth >= 760.dp && !editing
        Row(Modifier.fillMaxSize()) {
            if (detail == null || split || editing) {
                Column(Modifier.weight(if (split && detail != null) 0.46f else 1f).fillMaxHeight()) {
                    if (editing) {
                        val targets = visible.filter { it.canStop || it.canArchive }
                        OverviewBatchBar(
                            checked, targets.isNotEmpty() && targets.all { it.id in selected },
                            busy, onToggleAll = { all ->
                                selected = if (all) targets.mapTo(mutableSetOf()) { it.id } else emptySet()
                            },
                            onApply = { action ->
                                val eligible = checked.filter {
                                    if (action == OverviewAction.STOP) it.canStop else it.canArchive
                                }
                                apply(action, eligible)
                            },
                            onDone = ::exitEdit,
                        )
                    } else {
                        OverviewKindFilterBar(
                            kind, projection.counts, onKind = { kind = it; closeDetail() },
                            onRefresh = { refresh++ },
                        ) {
                            OverviewSelectionMenu(
                                entries, filter, canEdit = visible.any { it.canStop || it.canArchive },
                                onEdit = { editing = true; closeDetail() }, onBatch = onBatch,
                                current = { original ->
                                    val hostsNow = app.state.value.hosts
                                    app.requests.collectEntries(
                                        hostsNow, hostsNow.associate { it.id to it.state.value },
                                        hostsNow.associate { it.id to it.answers.state.value },
                                    ).singleOrNull { it.id == original.id }
                                },
                                connection = { host ->
                                    if (app.state.value.hostFilter != filter || app.hostById(host.id) !== host ||
                                        app.lock.locked.value
                                    ) null else host.voiceConnection
                                },
                            )
                        }
                    }
                    if (hosts.size > online.size) {
                        // A late disconnect must stay visible even when the list anchors
                        // its scroll position to the first project.
                        val names = hosts.filter { it.second.linkVisual != HostLinkVisual.Online }
                            .joinToString(" · ") { it.second.name }
                        Text(
                            YuyuStrings.t("Offline") + " · " + names,
                            style = YuyuType.facts, color = colors.ink2,
                            maxLines = 2, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp)
                                .background(colors.subtle, RoundedCornerShape(10.dp))
                                .clickable { onNavigate(AppRoute.Hosts) }.padding(12.dp),
                        )
                    }
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        state = listState,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                        contentPadding = PaddingValues(start = 14.dp, end = 14.dp, bottom = 108.dp),
                    ) {
                        if (kind == OverviewKind.ALL && !editing) {
                            item(key = "away") { OverviewAwayCard(app, projection, onNavigate, onOpenInbox) }
                        }
                        if (groups.isEmpty()) {
                            item(key = "empty") {
                                OverviewEmptyState(kind, hosts.isNotEmpty() && online.isEmpty()) {
                                    when {
                                        kind != OverviewKind.ALL -> kind = OverviewKind.ALL
                                        hosts.isNotEmpty() && online.isEmpty() -> onNavigate(AppRoute.Hosts)
                                        else -> onNavigate(AppRoute.NewSession())
                                    }
                                }
                            }
                        }
                        for (group in groups) {
                            item(key = group.id) {
                                OverviewProjectHeader(group, group.id in folded) {
                                    folded = folded.toggling(group.id)
                                }
                            }
                            if (group.id in folded) continue
                            items(group.items, key = { it.id }) { row ->
                                OverviewWorkRow(
                                    app = app,
                                    item = row,
                                    busy = busy,
                                    onApply = { action -> apply(action, listOf(row)) },
                                    editing = editing,
                                    checked = row.id in selected,
                                    focused = row.id == detail?.id,
                                    expanded = row.id in expanded,
                                    expandedFlow = kind == OverviewKind.WORKFLOW,
                                    onToggleChildren = { expanded = expanded.toggling(row.id) },
                                    onNavigate = onNavigate,
                                    onOpen = { stepId ->
                                        if (editing) {
                                            if (row.canStop || row.canArchive) {
                                                selected = if (row.id in selected) selected - row.id else selected + row.id
                                            }
                                        } else if (row.task == null && row.session == null && row.routine == null) {
                                            row.destination(app)?.let(onNavigate) ?: onOpenInbox()
                                        } else {
                                            opened = row.id
                                            step = stepId
                                        }
                                    },
                                )
                            }
                        }
                        if (kind == OverviewKind.ALL && projection.quietProjects > 0) {
                            item(key = "other-projects") {
                                TextButton(onClick = { kind = OverviewKind.SESSION }) {
                                    Text(YuyuStrings.tf("Quiet projects · %lld", projection.quietProjects), color = colors.ink2)
                                }
                            }
                        }
                    }
                }
            }
            if (detail != null && !editing) {
                if (split) VerticalDivider(color = colors.line)
                OverviewDetailPage(
                    app = app, item = detail, requestedStep = step, busy = busy,
                    onSelectStep = { step = it }, onNavigate = onNavigate, onBack = ::closeDetail,
                    onApply = { action -> apply(action, listOf(detail)) },
                    modifier = Modifier.weight(if (split) 0.54f else 1f).fillMaxHeight(),
                )
            }
        }
    }

    if (stop.isNotEmpty()) {
        AlertDialog(
            containerColor = colors.card,
            onDismissRequest = { stop = emptyList() },
            title = { Text(YuyuStrings.tf("Stop %lld items?", stop.size), color = colors.ink) },
            text = {
                Text(
                    YuyuStrings.t("Stopped workflows cannot be resumed. Sessions, worktrees and branches are kept.") +
                        "\n\n" + stop.joinToString("\n") { it.title },
                    Modifier.verticalScroll(rememberScrollState()), color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        OverviewActions.apply(app, OverviewAction.STOP, stop) { failure = it }
                        stop = emptyList()
                        exitEdit()
                    },
                    enabled = !busy,
                ) { Text(YuyuStrings.t("Stop"), color = colors.danger) }
            },
            dismissButton = {
                TextButton(onClick = { stop = emptyList() }) { Text(YuyuStrings.t("Keep running"), color = colors.ink) }
            },
        )
    }
    failure?.let { result ->
        AlertDialog(
            containerColor = colors.card,
            onDismissRequest = { failure = null },
            title = { Text(YuyuStrings.t("Some items could not be updated"), color = colors.ink) },
            text = {
                val summary = if (result.archived > 0) YuyuStrings.tf("Archived · %lld", result.archived) + "\n\n" else ""
                Text(summary + result.messages.joinToString("\n"), Modifier.verticalScroll(rememberScrollState()), color = colors.ink2)
            },
            confirmButton = {
                TextButton(onClick = { failure = null }) { Text(YuyuStrings.t("OK"), color = colors.primaryInk) }
            },
            dismissButton = {
                result.undo?.let { undo ->
                    TextButton(onClick = {
                        failure = null
                        if (app.state.value.toast?.onAction === undo) app.dismissToast()
                        undo()
                    }) { Text(YuyuStrings.t("Undo"), color = colors.primaryInk) }
                }
            },
        )
    }
}

private fun List<String>.toggling(id: String): List<String> = if (id in this) this - id else this + id

@Composable
private fun rememberWorkflowCancel(
    app: AppModel,
    items: List<OverviewWorkItem>,
    onNavigate: (AppRoute) -> Unit,
): OverviewWorkflowCancelCoordinator {
    var cancelState by remember { mutableStateOf(OverviewWorkflowCancelState()) }
    val jobs = items.mapNotNull { it.job?.toWorkflowCancelCandidate() }
    val latest by rememberUpdatedState(items)
    val coordinator = remember(app) {
        OverviewWorkflowCancelCoordinator(
            cancelTask = { hostId, taskId ->
                val target = latest.firstOrNull { it.host.id == hostId && it.task?.id == taskId }
                val host = target?.host ?: error(YuyuStrings.t("Failed to cancel"))
                check(host === app.hostById(hostId) && host.isOnline && host.state.value.accountId == target.state.accountId &&
                    host.state.value.tasks.any { it.id == taskId && it.isActiveWorkflowTask && it.createdAt == target.task?.createdAt }
                ) { YuyuStrings.t("Failed to cancel") }
                host.client.cancelTask(taskId)
                host.scheduleRefresh()
            },
            onCancelled = { app.showToast(YuyuStrings.tf("Cancelled \"%@\"", it.title)) },
            onError = { app.showToast(it.message ?: YuyuStrings.t("Failed to cancel")) },
            onStateChanged = { cancelState = it },
            isBusyExternally = { OverviewActions.busy },
        )
    }
    LaunchedEffect(jobs) { coordinator.reconcile(jobs) }
    cancelState.pending?.let { pending ->
        val row = items.firstOrNull { it.id == pending.jobId && it.host.id == pending.hostId }
        val task = row?.task
        if (row != null && task != null) {
            val origin = rememberSource(row.host, task, view = null, away = false).state.session
            WorkflowStopDialog(
                task, view = null,
                onStop = {
                    app.launchPersistentAction { coordinator.confirm(latest.mapNotNull { it.job?.toWorkflowCancelCandidate() }) }
                },
                onDismiss = { coordinator.dismiss() },
                back = origin?.let {
                    {
                        coordinator.dismiss()
                        onNavigate(app.conversationRoute(row.host, it))
                    }
                },
            )
        }
    }
    return coordinator
}

@Composable
private fun OverviewKindFilterBar(
    selected: OverviewKind,
    counts: Map<OverviewKind, Int>,
    onKind: (OverviewKind) -> Unit,
    onRefresh: () -> Unit,
    selection: @Composable () -> Unit,
) {
    val colors = Palette.colors
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Row(
            Modifier.weight(1f).horizontalScroll(rememberScrollState()).selectableGroup(),
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            for (kind in OverviewKind.entries) {
                val active = kind == selected
                val label = when (kind) {
                    OverviewKind.ALL -> YuyuStrings.t("All")
                    OverviewKind.WORKFLOW -> YuyuStrings.t("Workflows")
                    OverviewKind.SESSION -> YuyuStrings.t("Sessions")
                    OverviewKind.BOT -> YuyuStrings.t("Bots")
                    OverviewKind.ROUTINE -> YuyuStrings.t("Routines")
                }
                Text(
                    "$label ${counts[kind] ?: 0}",
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = if (active) colors.primaryInk else colors.ink2,
                    modifier = Modifier.clip(RoundedCornerShape(20.dp))
                        .background(if (active) colors.controlTint else colors.subtle)
                        .selectable(selected = active, role = Role.Tab) { onKind(kind) }
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                )
            }
        }
        YuyuGlassIconButton(icon = YuyuIcon.Refresh, contentDescription = YuyuStrings.t("Refresh overview"), onClick = onRefresh)
        selection()
    }
}

@Composable
internal fun OverviewSelectionMenu(
    entries: List<WaitingRequestEntry>,
    filter: String?,
    canEdit: Boolean,
    onEdit: () -> Unit,
    onBatch: (OverviewAnswerBatch) -> Unit,
    current: (WaitingRequestEntry) -> WaitingRequestEntry?,
    connection: (HostModel) -> Any?,
    answerer: (HostModel) -> RequestAnswerer = { it.answers },
) {
    val colors = Palette.colors
    val batch = remember(entries, filter, current, connection, answerer) {
        OverviewAnswerBatch.open(entries, filter, current, connection, answerer)
    }
    if (batch != null) {
        var menu by remember(filter) { mutableStateOf(false) }
        Box {
            TextButton(onClick = { menu = true }) {
                Text(YuyuStrings.t("Select"), style = YuyuType.buttonSmall, color = colors.primaryInk)
                YuyuIconView(YuyuIcon.ChevronDown, size = 14.dp, tint = colors.primaryInk)
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                if (canEdit) ListMenuItem(YuyuStrings.t("Select")) { menu = false; onEdit() }
                ListMenuItem(YuyuStrings.t("Answer together…")) { menu = false; onBatch(batch) }
            }
        }
    } else if (canEdit) TextButton(onClick = onEdit) {
        Text(YuyuStrings.t("Select"), style = YuyuType.buttonSmall, color = colors.primaryInk)
    }
}

@Composable
private fun OverviewBatchBar(
    selected: List<OverviewWorkItem>,
    all: Boolean,
    busy: Boolean,
    onToggleAll: (Boolean) -> Unit,
    onApply: (OverviewAction) -> Unit,
    onDone: () -> Unit,
) {
    val colors = Palette.colors
    val toArchive = selected.count { it.canArchive }
    val toStop = selected.count { it.canStop }
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TextButton(onClick = { onToggleAll(!all) }) {
            Text(if (all) YuyuStrings.t("Deselect all") else YuyuStrings.t("Select all"), color = colors.primaryInk)
        }
        TextButton(enabled = !busy && toStop > 0, onClick = { onApply(OverviewAction.STOP) }) {
            Text("${YuyuStrings.t("Stop")} $toStop", color = if (toStop > 0) colors.danger else colors.ink2)
        }
        TextButton(enabled = !busy && toArchive > 0, onClick = { onApply(OverviewAction.ARCHIVE) }) {
            Text("${YuyuStrings.t("Archive")} $toArchive", color = if (toArchive > 0) colors.primaryInk else colors.ink2)
        }
        TextButton(onClick = onDone) { Text(YuyuStrings.t("Done"), color = colors.ink) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun OverviewProjectHeader(group: OverviewProjectGroup, folded: Boolean, onToggle: () -> Unit) {
    val colors = Palette.colors
    Row(
        Modifier.fillMaxWidth().semantics { heading() }.clickable(onClick = onToggle)
            .heightIn(min = 44.dp).padding(vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(if (folded) YuyuIcon.ChevronRight else YuyuIcon.ChevronDown, size = 16.dp, tint = colors.ink2)
        if (LocalDensity.current.fontScale > 1.3f && group.waiting + group.running > 0) {
            Column(Modifier.weight(1f)) {
                Text(group.name, style = YuyuType.rowTitle, color = colors.ink)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { OverviewProjectCounts(group) }
            }
        } else {
            Text(group.name, Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink)
            OverviewProjectCounts(group)
        }
    }
}

@Composable
private fun OverviewProjectCounts(group: OverviewProjectGroup) {
    val colors = Palette.colors
    if (group.waiting > 0) Text(
        YuyuStrings.tf("%lld waiting (Overview)", group.waiting), style = YuyuType.tag, color = colors.att,
    )
    if (group.running > 0) Text(
        YuyuStrings.tf("%lld running (Overview)", group.running), style = YuyuType.tag, color = colors.ink2,
    )
    if (group.running + group.waiting == 0) Text(group.items.size.toString(), color = colors.ink2, style = YuyuType.facts)
}

internal fun YuyuColors.overviewStatusTint(bucket: Bucket) = when (bucket) {
    Bucket.WAITING -> attTint
    Bucket.STOPPED -> dangerTint
    Bucket.RUNNING -> subtle
    Bucket.DONE_UNREAD -> successTint
    Bucket.IDLE -> subtle
}

@Composable
internal fun OverviewStatus(item: OverviewWorkItem) {
    val colors = Palette.colors
    val tint = colors.overviewStatusTint(item.bucket)
    val text = when (item.bucket) {
        Bucket.WAITING -> YuyuStrings.t("Needs you (Inbox)")
        Bucket.STOPPED -> YuyuStrings.t("Stopped")
        Bucket.RUNNING -> YuyuStrings.t("Running")
        Bucket.DONE_UNREAD -> YuyuStrings.t("Unread")
        Bucket.IDLE -> YuyuStrings.t("Quiet (Overview)")
    }
    Text(
        text, color = colors.ink, style = YuyuType.tag,
        modifier = Modifier.background(tint, RoundedCornerShape(7.dp)).padding(horizontal = 7.dp, vertical = 3.dp),
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun OverviewWorkRow(
    app: AppModel,
    item: OverviewWorkItem,
    busy: Boolean,
    onApply: (OverviewAction) -> Unit,
    editing: Boolean,
    checked: Boolean,
    focused: Boolean,
    expanded: Boolean,
    expandedFlow: Boolean,
    onToggleChildren: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onOpen: (String?) -> Unit,
) {
    val colors = Palette.colors
    var menu by remember(item.id, editing) { mutableStateOf(false) }
    val shape = RoundedCornerShape(15.dp)
    val type = when (item.kind) {
        OverviewKind.BOT -> YuyuStrings.t("Bot")
        OverviewKind.WORKFLOW -> YuyuStrings.t("Workflow")
        OverviewKind.ROUTINE -> YuyuStrings.t("Routine")
        else -> YuyuStrings.t("Session")
    }
    Column(
        Modifier.fillMaxWidth().clip(shape).background(colors.card)
            .border(if (focused) 1.dp else 0.5.dp, if (focused) colors.control else colors.line, shape)
            .combinedClickable(
                onClick = { onOpen(null) },
                onLongClick = if (editing) null else ({ menu = true }),
            ).padding(horizontal = 13.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (editing) Checkbox(
                checked = checked, enabled = item.canStop || item.canArchive, onCheckedChange = null,
            )
            Text(
                item.title, Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink,
                maxLines = 3, overflow = TextOverflow.Ellipsis,
            )
            OverviewStatus(item)
        }
        if (item.activity.isNotBlank() && item.activity != item.title) Text(
            item.activity, color = colors.ink2, style = YuyuType.facts, maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
        item.task?.let { task ->
            OverviewMiniFlowchart(task, item.state, expandedFlow, onStep = onOpen)
        }
        val plan = item.session?.plan
        val progress = if (plan != null && plan.total > 0) {
            val current = minOf(plan.total, maxOf(plan.done + 1, (plan.current?.index ?: plan.done) + 1))
            "$current/${plan.total}"
        } else null
        val time = item.updatedAt.takeIf { it > 0 }?.let { formatShortAgo(it) }
        Text(
            listOfNotNull(type, item.state.name, progress, time).joinToString(" · "),
            color = colors.ink2, style = YuyuType.tag,
        )
        if (!editing) OverviewRowMenu(app, item, menu, busy, { menu = false }, onNavigate, onApply)
        if (item.children.isNotEmpty() && !editing) {
            Text(
                YuyuStrings.tf("Sub-sessions · %lld", item.children.size),
                Modifier.clickable(onClick = onToggleChildren).padding(vertical = 7.dp),
                color = colors.primaryInk, style = YuyuType.facts,
            )
            if (expanded) for (child in item.children) {
                Text(
                    child.displayTitle,
                    Modifier.fillMaxWidth().clickable { onNavigate(AppRoute.Session(SessionRef(item.host.id, child.id))) }
                        .padding(start = 12.dp, top = 9.dp, bottom = 9.dp),
                    style = YuyuType.facts, color = colors.ink,
                )
            }
        }
    }
}

@Composable
private fun OverviewAwayCard(
    app: AppModel,
    projection: OverviewProjection,
    onNavigate: (AppRoute) -> Unit,
    onOpenInbox: () -> Unit,
) {
    val tracker = overviewAway
    val ids = projection.waiting.map { it.id }
    val reports = projection.reports
    val batch = tracker.activeBatchKey(ids, reports.map { it.id }) ?: return
    val colors = Palette.colors
    Column(
        Modifier.fillMaxWidth().padding(top = 6.dp).background(colors.subtle, RoundedCornerShape(16.dp)).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(YuyuStrings.t("While you were away"), style = YuyuType.rowTitle, color = colors.ink)
        if (ids.isNotEmpty()) {
            Text(YuyuStrings.tf("%lld waiting (Overview)", ids.size), style = YuyuType.facts, color = colors.ink2)
            for (row in projection.waiting.take(3)) {
                Text(
                    row.title, Modifier.fillMaxWidth().clickable { row.waiting?.let(onNavigate) ?: onOpenInbox() }
                        .padding(vertical = 5.dp),
                    style = YuyuType.facts, color = colors.primaryInk,
                )
            }
        }
        for (thread in reports.take(3)) {
            Text(
                thread.latest.title, Modifier.fillMaxWidth().clickable {
                    onNavigate(AppRoute.OverviewDetail(thread.hostId, "inbox:${thread.latest.id}"))
                }.padding(vertical = 5.dp),
                style = YuyuType.facts, color = colors.primaryInk,
            )
        }
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            TextButton(onClick = onOpenInbox) { Text(YuyuStrings.t("Inbox"), color = colors.primaryInk) }
            TextButton(onClick = { dismissOverviewAway(app, batch) }) {
                Text(YuyuStrings.t("Got it"), color = colors.ink2)
            }
        }
    }
}

@Composable
private fun OverviewEmptyState(kind: OverviewKind, offline: Boolean, onOpen: () -> Unit) {
    val colors = Palette.colors
    Column(
        Modifier.fillMaxWidth().padding(vertical = 52.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(YuyuIcon.Overview, size = 32.dp, tint = colors.ink2)
        val filtered = kind != OverviewKind.ALL
        Text(
            when {
                filtered -> YuyuStrings.t("No matching work")
                offline -> YuyuStrings.t("Computer is offline")
                else -> YuyuStrings.t("Nothing in progress")
            },
            style = YuyuType.rowTitle, color = colors.ink,
        )
        TextButton(onClick = onOpen) {
            Text(
                when {
                    filtered -> YuyuStrings.t("All")
                    offline -> YuyuStrings.t("Computers")
                    else -> YuyuStrings.t("New session")
                }, color = colors.primaryInk,
            )
        }
    }
}
