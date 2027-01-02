package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.directOnlyHomeHint
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.share.PendingBotShare
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.bots.PendingBotSharesStrip
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeHostEmptyProjectsNote
import com.anzhiyu.yuyucode.android.ui.home.HomeHostNoProjectsHint
import com.anzhiyu.yuyucode.android.ui.home.HomeHostProjectGroup
import com.anzhiyu.yuyucode.android.ui.home.HomeLazyItemsLayout
import com.anzhiyu.yuyucode.android.ui.home.HomeProject
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState
import com.anzhiyu.yuyucode.android.ui.home.compactHeaderConnection
import com.anzhiyu.yuyucode.android.ui.home.homeHostFoldKey
import com.anzhiyu.yuyucode.kit.model.BotChatOrder
import com.anzhiyu.yuyucode.kit.model.HOME_BOTS_FOLD_KEY
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.kit.model.HomeTreeProjectMeta
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.resolveHomeTreeExpanded
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

@Stable
internal class CardHomeActions(
    val navigate: (AppRoute) -> Unit,
    val openProject: (HomeProject) -> Unit,
    val newSession: (HomeProject) -> Unit,
    val moveBot: (String, String) -> Unit,
    val movePinnedBots: (HostModel, List<String>) -> Unit,
    val moveProject: (HostModel?, Boolean, Boolean, Int, Int, List<String>, List<String>) -> Unit,
    val peek: (HomeBotItem) -> Unit,
    val showComputerPlace: Boolean,
    val pinSession: (HostModel, SessionSummary, PinPlace?) -> Unit,
    val openPinSession: (HostModel, SessionSummary) -> Unit,
    val openPinTask: (HostModel, TaskSummary) -> Unit,
    val cleanup: () -> Unit,
    val archived: () -> Unit,
    val rename: (HostModel, SessionSummary) -> Unit,
    val archive: (HostModel, SessionSummary) -> Unit,
    val delete: (HostModel, SessionSummary) -> Unit,
    val deleteTask: (HostModel, TaskSummary) -> Unit,
    val projectMenu: @Composable (HomeProject, Boolean, Boolean, () -> Unit) -> Unit,
    val botMenu: @Composable (HomeBotItem, Boolean, Boolean, () -> Unit) -> Unit,
)

@Stable
internal class CardHomeState(
    val app: AppModel,
    val actions: CardHomeActions,
    val folds: Map<String, Boolean>,
    val reorder: VerticalDragReorderState,
    val grouped: Boolean,
    val sort: HomeProjectSort,
    val nowMs: Long,
    val expanded: Map<String, Boolean>,
    val lists: Map<String, CardList>,
    val opened: MutableState<String?>,
    val motion: CardHomeMotion,
    val record: WorkflowRecordNotice,
    val showAll: SnapshotStateMap<String, Boolean>,
    val botPaging: HomeBotPagingController,
    val live: CardHomeLiveSnapshot,
    val zone: ZoneId = ZoneId.systemDefault(),
    val today: LocalDate = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate(),
    val sectionOrders: Map<String, CardSectionsOrder> = emptyMap(),
)

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun CardHome(
    app: AppModel,
    snapshot: HomeProjectsSnapshot,
    needs: List<WaitingRequestEntry>,
    nowMs: Long,
    bots: List<HomeBotItem>,
    showBots: Boolean,
    idleBots: List<HomeBotItem>,
    grouped: Boolean,
    sort: HomeProjectSort,
    showEmpty: Boolean,
    folds: Map<String, Boolean>,
    botChatOrders: Map<String, BotChatOrder>,
    region: RelayRegionService.Snapshot,
    shares: List<Pair<String, List<PendingBotShare>>>,
    sidebar: Boolean,
    transparentBackground: Boolean,
    listState: LazyListState,
    reorder: VerticalDragReorderState,
    top: Dp,
    bottom: Dp,
    actions: CardHomeActions,
    header: @Composable () -> Unit,
    restarting: @Composable (String) -> Unit,
    empty: @Composable () -> Unit,
) {
    val isTablet = LocalConfiguration.current.smallestScreenWidthDp >= 600
    val rows = remember(snapshot, bots, needs, botChatOrders, LocalLanguageVersion.current) {
        cardHomeRows(snapshot, bots, needs, botChatOrders)
    }
    var activeOnly by rememberSaveable { mutableStateOf(false) }
    val sections = remember(rows, showBots, activeOnly) {
        val all = if (showBots) rows.bots + rows.projects else rows.projects
        if (activeOnly) all.mapNotNull { it.activeOnly() } else all
    }
    val pinned = remember(rows, showBots, activeOnly) {
        rows.pinned.filter { (showBots || it.chat == null) && (!activeOnly || it.priority < 3) }
    }
    val expanded = remember(sections, folds) {
        resolveHomeTreeExpanded(
            sections.filter { it.project != null }.map { HomeTreeProjectMeta(it.key, it.rows.isEmpty(), it.running + it.waiting > 0) }, folds,
        )
    }
    val opened = remember(grouped) { mutableStateOf<String?>(null) }
    LaunchedEffect(listState, opened) {
        snapshotFlow { listState.isScrollInProgress }.collect { if (it) opened.value = null }
    }
    val groups = remember(snapshot) { snapshot.groups.distinctBy { it.id } }
    val groupsById = remember(groups) { groups.associateBy { it.id } }
    val foldKeys = remember(sections, grouped, groups) {
        sections.map { it.key } + if (grouped) groups.map { homeHostFoldKey(it.id) }
        else listOf(HOME_BOTS_FOLD_KEY, "card-projects")
    }
    val sectionGroups = remember(grouped, groups, sections, showBots) {
        if (grouped) {
            val byHost = sections.groupBy { it.host.id }
            groups.map { group -> homeHostFoldKey(group.id) to byHost[group.id].orEmpty() }
        } else {
            buildList {
                if (showBots) add(HOME_BOTS_FOLD_KEY to sections.filter { it.bot != null })
                add("card-projects" to sections.filter { it.project != null })
            }
        }
    }
    val sectionChildrenByKey = remember(sectionGroups) { sectionGroups.toMap() }
    val sectionOrders = rememberCardSectionsOrders(sectionGroups, reorder)
    val nonChatPins = remember(pinned) { pinned.filter { it.chat == null } }
    val nonChatPinsByHost = remember(nonChatPins, grouped) {
        if (grouped) nonChatPins.groupBy { it.node.host.id } else emptyMap()
    }
    val waitingByHost = remember(needs) { needs.groupingBy { it.host.id }.eachCount() }
    val zone = ZoneId.systemDefault()
    val today = remember(nowMs, zone) { Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate() }
    val lists = rememberCardLists(sections)
    val motion = rememberCardMotion(listState)
    val record = rememberWorkflowRecordNotice()
    val showAll = app.homeShowAllKeys
    val botPaging = rememberHomeBotPaging(app)
    val live = remember { CardHomeLiveSnapshot() }
    val sectionsByKey = remember(sections) { sections.associateBy { it.key } }
    val density = LocalDensity.current
    val defaultHeights = remember(density) { HomeLazyItemHeightDefaults.fromDensity(density) }
    val measuredHeights = remember { HashMap<Any, Int>() }
    DisposableEffect(reorder) {
        onDispose { reorder.setHeadingLayoutResolver(null) }
    }
    SideEffect {
        live.sections = sectionsByKey
        live.lists = lists
        live.botChatOrders = botChatOrders
        reorder.setHeadingLayoutResolver { collapsed ->
            for (info in listState.layoutInfo.visibleItemsInfo) {
                measuredHeights[info.key] = info.size
            }
            computeHomeLazyItemsLayout(
                grouped = grouped,
                groups = groups,
                sectionOrders = sectionOrders,
                folds = folds,
                expandedMap = expanded,
                lists = lists,
                showAll = showAll,
                recordSince = record.since,
                pinnedKeys = pinned.map { it.key },
                shareHostIds = shares.map { it.first },
                showBots = showBots,
                nowMs = nowMs,
                collapsed = collapsed,
                measuredHeights = measuredHeights,
                defaults = defaultHeights,
            )
        }
    }
    val state = remember(
        app, actions, folds, reorder, grouped, sort, nowMs, expanded, lists, opened, motion, record, showAll, botPaging, live, zone, today, sectionOrders,
    ) {
        CardHomeState(
            app, actions, folds, reorder, grouped, sort, nowMs, expanded, lists, opened,
            motion, record, showAll, botPaging, live, zone, today, sectionOrders,
        )
    }
    val onToggleActiveOnly = remember { { activeOnly = !activeOnly } }
    val onRetryShare = remember(app) { { shareId: String -> app.retryPendingBotShare(shareId) } }
    val onCancelShare = remember(app) { { shareId: String -> app.cancelPendingBotShare(shareId) } }
    val onShowAllEmpty = remember(app) { { app.setHomeShowEmptyProjects(true) } }
    val menu: @Composable (HomeHostProjectGroup?, () -> Unit) -> Unit = { group, dismiss ->
        CardHomeMenu(
            state, group, groups.size > 1, foldKeys, showBots, showEmpty, activeOnly, idleBots,
            onFilter = onToggleActiveOnly, dismiss = dismiss,
        )
    }
    LazyColumn(
        state = listState,
        userScrollEnabled = reorder.draggingItemKey == null && reorder.holdingItemKey == null,
        modifier = Modifier.fillMaxSize().testTag("home_list").then(
            if (transparentBackground && !sidebar) Modifier else Modifier.background(Palette.colors.desk),
        ).padding(top = top),
        contentPadding = PaddingValues(top = if (sidebar) 0.dp else 6.dp, bottom = bottom),
    ) {
        item("home-notices", contentType = "notices") { Column { header() } }
        for ((hostId, pending) in shares) item("shares:$hostId", contentType = "shares") {
            PendingBotSharesStrip(
                items = pending, isOnline = groupsById[hostId]?.host?.isOnline == true,
                onRetry = onRetryShare, onCancel = onCancelShare,
                namesBot = true, modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
        if (pinned.isNotEmpty()) {
            item("pinned-heading", contentType = "pinned-heading") {
                Row(
                    Modifier.padding(horizontal = 20.dp, vertical = 12.dp).semantics { heading() },
                    horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically,
                ) {
                    YuyuIconView(YuyuIcon.Pin, tint = Palette.colors.ink, size = 16.dp)
                    Text(YuyuStrings.t("Pinned"), color = Palette.colors.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            pinned.forEach { cardRow(it, state, pinned = true) }
        }

        fun connection(group: HomeHostProjectGroup) {
            val host = group.hostState
            val linkVisual = host.effectiveLinkVisual(nowMs)
            when {
                host.linkVisual != HostLinkVisual.Online && host.isActivelyRestartingForUpdate(nowMs) ->
                    item("restart:${group.id}", contentType = "restart") { restarting(host.name) }
                linkVisual == HostLinkVisual.Failed || linkVisual == HostLinkVisual.Offline ->
                    item("retry:${group.id}", contentType = "retry") {
                        val copy = cardHomeOfflineCopy(host, grouped = grouped, isTablet = isTablet, nowMs = nowMs)
                        val onRetry = remember(group.host) { { group.host.remote?.retry(); Unit } }
                        Row(
                            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)
                                .background(Palette.colors.card, androidx.compose.foundation.shape.RoundedCornerShape(18.dp))
                                .padding(horizontal = 14.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically,
                        ) {
                            YuyuIconView(YuyuIcon.WifiOff, tint = Palette.colors.ink3)
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(copy.headline, color = Palette.colors.ink2)
                                copy.detail?.let { detail ->
                                    Text(detail, style = YuyuType.facts, color = Palette.colors.ink3)
                                }
                            }
                            TextButton(onClick = onRetry) {
                                Text(YuyuStrings.t("Retry"), color = Palette.colors.control)
                            }
                        }
                    }
            }
        }

        fun section(key: String, group: HomeHostProjectGroup?, children: List<CardHomeSection>, botList: Boolean) {
            val host = group?.hostState
            val visual = host?.effectiveLinkVisual(nowMs)
            val open = folds[key] != false
            val offline = visual == HostLinkVisual.Failed || visual == HostLinkVisual.Offline
            val ownPins = if (botList) emptyList() else if (group != null) nonChatPinsByHost[group.id].orEmpty() else nonChatPins
            stickyHeader(key = key, contentType = "device-header") {
                var options by remember { mutableStateOf(false) }
                val anyOnline = groups.any { it.host.isOnline }
                val onToggleFold = remember(app, key, open) { { app.setHomeFold(key, !open) } }
                val onOpenMenu = remember { { options = true } }
                val onAdd: (() -> Unit)? = remember(offline, anyOnline, botList, actions, group?.id) {
                    if (offline || !anyOnline) null else ({
                        if (botList) actions.navigate(AppRoute.NewBot())
                        else actions.navigate(AppRoute.NewSession(NewSessionTarget(hostId = group?.id)))
                    })
                }
                Box(Modifier.fillMaxWidth().background(Palette.colors.desk).padding(horizontal = 12.dp)) {
                    HomeDeviceHeader(
                        name = host?.name ?: YuyuStrings.t(if (botList) "Bots" else "Projects"),
                        detail = host?.compactHeaderConnection(region, app.regions.main, nowMs).orEmpty(),
                        optionalDetail = visual == HostLinkVisual.Online &&
                            host?.linkVisual == HostLinkVisual.Online && !host.needsYuyuUpdate,
                        running = children.sumOf { it.runningAt(nowMs) } + ownPins.sumOf { it.runningAt(nowMs) },
                        waiting = if (group != null) waitingByHost[group.id] ?: 0
                            else children.sumOf { it.waiting } + ownPins.sumOf { it.waiting },
                        expanded = open, offline = offline,
                        reconnecting = visual == HostLinkVisual.Reconnecting || visual == HostLinkVisual.Connecting,
                        onClick = onToggleFold,
                        onLongClick = onOpenMenu,
                        onAdd = onAdd,
                    )
                    if (options) menu(group) { options = false }
                }
            }
            if (group != null) connection(group)
            if (!open) return
            cardSections(children, state, key)
            if (children.isEmpty() && !botList) {
                val hidden = group?.hiddenEmptyCount ?: snapshot.hiddenEmptyCount
                item("empty:$key", contentType = "empty") {
                    when {
                        activeOnly -> Text(
                            YuyuStrings.t("Nothing running or waiting right now."),
                            Modifier.padding(horizontal = 20.dp, vertical = 8.dp), color = Palette.colors.ink3,
                        )
                        hidden > 0 -> HomeHostEmptyProjectsNote(hiddenCount = hidden, onShowAll = onShowAllEmpty)
                        host != null && host.loaded && host.projects.isNotEmpty() ->
                            HomeHostNoProjectsHint(hostState = host, nowMs = nowMs)
                    }
                }
            }
        }

        if (grouped) {
            groups.forEachIndexed { index, group ->
                if (index > 0) item("gap:${group.id}", contentType = "gap") { Spacer(Modifier.height(14.dp)) }
                val key = homeHostFoldKey(group.id)
                section(key, group, sectionChildrenByKey[key].orEmpty(), false)
            }
        } else {
            groups.forEach { connection(it) }
            if (showBots) section(HOME_BOTS_FOLD_KEY, null, sectionChildrenByKey[HOME_BOTS_FOLD_KEY].orEmpty(), true)
            section("card-projects", null, sectionChildrenByKey["card-projects"].orEmpty(), false)
        }
        item("empty-home", contentType = "empty-home") { empty() }
    }
}

@Composable
private fun CardHomeMenu(
    state: CardHomeState,
    group: HomeHostProjectGroup?,
    several: Boolean,
    keys: List<String>,
    showBots: Boolean,
    showEmpty: Boolean,
    activeOnly: Boolean,
    idle: List<HomeBotItem>,
    onFilter: () -> Unit,
    dismiss: () -> Unit,
) {
    val app = state.app
    val scope = rememberCoroutineScope()
    DropdownMenu(expanded = true, onDismissRequest = dismiss) {
        @Composable
        fun option(title: String, selected: Boolean = false, action: () -> Unit) {
            DropdownMenuItem(
                text = { Text(title, color = if (selected) Palette.colors.control else Palette.colors.ink) },
                onClick = { dismiss(); action() },
                trailingIcon = { if (selected) YuyuIconView(YuyuIcon.Check, tint = Palette.colors.control) },
            )
        }
        if (group != null) {
            if (several) option(YuyuStrings.tf("Show only %@", group.hostState.name)) { app.pickComputer(group.id) }
            option(YuyuStrings.t("Computer settings")) { state.actions.navigate(AppRoute.Host(group.id)) }
            if (group.host.isOnline) option(YuyuStrings.t("New Bot")) { state.actions.navigate(AppRoute.NewBot(group.id)) }
        }
        if (several) {
            option(YuyuStrings.t("By computer"), state.grouped) { app.setHomeProjectLayout(HomeProjectLayout.COMPUTER) }
            option(YuyuStrings.t("Flat list"), !state.grouped) { app.setHomeProjectLayout(HomeProjectLayout.FLAT) }
        }
        for (sort in HomeProjectSort.entries) {
            val label = when (sort) {
                HomeProjectSort.NAME -> "Name"
                HomeProjectSort.RECENT -> "Recent activity"
                HomeProjectSort.CUSTOM -> "Custom"
            }
            option(YuyuStrings.t(label), state.sort == sort) { app.setHomeProjectSort(sort) }
        }
        option(YuyuStrings.t("Active only (Home)"), activeOnly, onFilter)
        option(YuyuStrings.t("Show empty projects"), showEmpty) { app.setHomeShowEmptyProjects(!showEmpty) }
        option(YuyuStrings.t("Show Bots"), showBots) { app.setHomeShowBots(!showBots) }
        val closed = keys.all { state.folds[it] == false }
        option(YuyuStrings.t(if (closed) "Expand all" else "Collapse all")) { app.setHomeFolds(keys.associateWith { closed }) }
        if (idle.isNotEmpty()) {
            option(YuyuStrings.t("Clean up idle Bots"), action = state.actions.cleanup)
            option(YuyuStrings.tf("%d Bots idle for 30+ days", idle.size) + " · " + YuyuStrings.t("Dismiss")) {
                scope.launch {
                    idle.groupBy { it.host }.forEach { (host, items) -> host.dismissIdleBots(items.map { it.bot.id }) }
                }
            }
        }
        option(YuyuStrings.t("Archived sessions"), action = state.actions.archived)
    }
}

internal data class CardHomeOfflineCopy(
    val headline: String,
    val detail: String?,
)

internal fun cardHomeOfflineCopy(
    host: HostUiState,
    grouped: Boolean,
    isTablet: Boolean,
    nowMs: Long = System.currentTimeMillis(),
): CardHomeOfflineCopy = CardHomeOfflineCopy(
    headline = listOfNotNull(
        host.name.takeUnless { grouped },
        YuyuStrings.t("Can’t connect to this computer"),
    ).joinToString(" · "),
    detail = directOnlyHomeHint(host, isTablet = isTablet, nowMs = nowMs),
)

internal data class HomeLazyItemHeightDefaults(
    val noticesPx: Int,
    val sharePx: Int,
    val pinnedHeadingPx: Int,
    val pinnedRowPx: Int,
    val gapPx: Int,
    val deviceHeaderPx: Int,
    val connectionPx: Int,
    val botHeadingPx: Int,
    val folderHeadingPx: Int,
    val movedPx: Int,
    val cardRowPx: Int,
    val tailPx: Int,
    val emptyPx: Int,
) {
    companion object {
        fun fromDensity(density: androidx.compose.ui.unit.Density): HomeLazyItemHeightDefaults = with(density) {
            HomeLazyItemHeightDefaults(
                noticesPx = 12.dp.roundToPx(),
                sharePx = 68.dp.roundToPx(),
                pinnedHeadingPx = 46.dp.roundToPx(),
                pinnedRowPx = 74.dp.roundToPx(),
                gapPx = 14.dp.roundToPx(),
                deviceHeaderPx = 48.dp.roundToPx(),
                connectionPx = 60.dp.roundToPx(),
                botHeadingPx = 66.dp.roundToPx(),
                folderHeadingPx = 60.dp.roundToPx(),
                movedPx = 56.dp.roundToPx(),
                cardRowPx = 74.dp.roundToPx(),
                tailPx = 48.dp.roundToPx(),
                emptyPx = 44.dp.roundToPx(),
            )
        }
    }
}

/**
 * Computes LazyColumn item indices and row heights for both the collapsed state (while dragging a
 * Bot or Project heading) and the expanded state (after dropping it), using measured heights when
 * known and [defaults] otherwise so scroll anchoring never depends on whether the heading widget
 * remained mounted after sections above collapsed or re-expanded.
 */
internal fun computeHomeLazyItemsLayout(
    grouped: Boolean,
    groups: List<HomeHostProjectGroup>,
    sectionOrders: Map<String, CardSectionsOrder>,
    folds: Map<String, Boolean>,
    expandedMap: Map<String, Boolean>,
    lists: Map<String, CardList>,
    showAll: Map<String, Boolean>,
    recordSince: Long,
    pinnedKeys: List<String>,
    shareHostIds: List<String>,
    showBots: Boolean,
    nowMs: Long,
    collapsed: Boolean,
    measuredHeights: Map<Any, Int> = emptyMap(),
    defaults: HomeLazyItemHeightDefaults = HomeLazyItemHeightDefaults(
        noticesPx = 12, sharePx = 68, pinnedHeadingPx = 46, pinnedRowPx = 74, gapPx = 14,
        deviceHeaderPx = 48, connectionPx = 60, botHeadingPx = 66, folderHeadingPx = 60,
        movedPx = 56, cardRowPx = 74, tailPx = 48, emptyPx = 44,
    ),
): HomeLazyItemsLayout {
    val indices = HashMap<String, Int>()
    val heights = ArrayList<Int>(64)

    fun addItem(key: String, defaultHeight: Int) {
        indices[key] = heights.size
        heights.add(measuredHeights[key] ?: defaultHeight)
    }

    addItem("home-notices", defaults.noticesPx)
    for (hostId in shareHostIds) addItem("shares:$hostId", defaults.sharePx)
    if (pinnedKeys.isNotEmpty()) {
        addItem("pinned-heading", defaults.pinnedHeadingPx)
        for (pinKey in pinnedKeys) addItem(pinKey, defaults.pinnedRowPx)
    }

    fun hasConnectionBanner(group: HomeHostProjectGroup): Boolean {
        val host = group.hostState
        val linkVisual = host.effectiveLinkVisual(nowMs)
        return (host.linkVisual != HostLinkVisual.Online && host.isActivelyRestartingForUpdate(nowMs)) ||
            linkVisual == HostLinkVisual.Failed || linkVisual == HostLinkVisual.Offline
    }

    fun emitConnectionBanner(group: HomeHostProjectGroup) {
        val host = group.hostState
        val linkVisual = host.effectiveLinkVisual(nowMs)
        when {
            host.linkVisual != HostLinkVisual.Online && host.isActivelyRestartingForUpdate(nowMs) ->
                addItem("restart:${group.id}", defaults.connectionPx)
            linkVisual == HostLinkVisual.Failed || linkVisual == HostLinkVisual.Offline ->
                addItem("retry:${group.id}", defaults.connectionPx)
        }
    }

    fun isSectionOpen(section: CardHomeSection): Boolean {
        if (collapsed || section.rows.isEmpty()) return false
        return folds[section.key] ?: expandedMap[section.key] ?: lists[section.key]?.plan?.opensByItself ?: true
    }

    fun emitSection(key: String, group: HomeHostProjectGroup?, botList: Boolean) {
        addItem(key, defaults.deviceHeaderPx)
        if (group != null) emitConnectionBanner(group)
        if (folds[key] == false) return
        val ordered = sectionOrders[key]?.ordered.orEmpty()
        for (sec in ordered) {
            addItem(sec.key, if (sec.bot != null) defaults.botHeadingPx else defaults.folderHeadingPx)
            if (isSectionOpen(sec)) {
                val moved = sec.project?.movedToRecord(recordSince).orEmpty()
                if (sec.project != null && moved.isNotEmpty()) {
                    addItem("moved:${sec.key}", defaults.movedPx)
                }
                val list = lists[sec.key]
                if (list != null) {
                    val visible = list.visibleRowKeys(sec.key, folds, showAll)
                    for (rowKey in visible) addItem(rowKey, defaults.cardRowPx)
                    val remaining = (list.totalRows - visible.size).coerceAtLeast(0)
                    val showingExtra = showAll[sec.key] == true && list.allKeys.size > list.plan.full.size
                    val hasPrimaryTail = remaining > 0 || showingExtra || (showAll[sec.key] != true && list.plan.canShorten)
                    if (hasPrimaryTail) addItem("tail:${sec.key}", defaults.tailPx)
                    if (sec.bot != null && sec.dispatched.isNotEmpty()) {
                        addItem("dispatched:${sec.key}", defaults.tailPx)
                    }
                }
            }
        }
        if (ordered.isEmpty() && !botList) addItem("empty:$key", defaults.emptyPx)
    }

    if (grouped) {
        groups.forEachIndexed { i, group ->
            if (i > 0) addItem("gap:${group.id}", defaults.gapPx)
            emitSection(homeHostFoldKey(group.id), group, botList = false)
        }
    } else {
        groups.forEach { if (hasConnectionBanner(it)) emitConnectionBanner(it) }
        if (showBots) emitSection(HOME_BOTS_FOLD_KEY, null, botList = true)
        emitSection("card-projects", null, botList = false)
    }
    return HomeLazyItemsLayout(indexByKey = indices, heightsPx = heights)
}
