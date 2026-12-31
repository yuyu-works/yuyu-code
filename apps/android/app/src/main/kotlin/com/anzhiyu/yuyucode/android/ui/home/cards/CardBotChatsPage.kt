package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.*
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.bots.BotChatPagesFooterCard
import com.anzhiyu.yuyucode.android.ui.bots.rememberBotChatPagesLoader
import com.anzhiyu.yuyucode.android.ui.bots.BotPageScreen
import com.anzhiyu.yuyucode.android.ui.bots.BotWorkRecordScreen
import com.anzhiyu.yuyucode.android.ui.bots.chatDisplayTitle
import com.anzhiyu.yuyucode.android.ui.bots.chatPreviewText
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.android.ui.home.*
import com.anzhiyu.yuyucode.kit.model.*
import java.util.UUID
import kotlinx.coroutines.launch

internal enum class ChatTab(val label: String) {
    Chats("Chats"), Dispatched("Dispatched (Home)"), Archived("Archived");

    fun showsSearch(totalChats: Int): Boolean = this != Archived || totalChats > 0
}

private enum class BotDetail { Bot, Record }

@Composable
internal fun BotListRoute(
    app: AppModel,
    host: HostModel,
    botId: String,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
    dispatched: Boolean = false,
    projectId: String? = null,
) {
    if (!homeCardsEnabled()) {
        if (dispatched) BotWorkRecordScreen(app, host, botId, onNavigate, onBack)
        else BotPageScreen(app, host, botId, onNavigate, onBack)
        return
    }
    val index = rememberDispatchedRows(app)
    // A removed project leaves the user on the Bot's unfiltered Dispatched tab.
    val batch = projectId?.let { index.projects[it] }
    key(host.id, botId, batch?.id, dispatched) {
        CardBotChatsPage(app, host, botId, onNavigate, onBack, dispatched, index, batch)
    }
}

@Composable
internal fun CardBotChatsPage(
    app: AppModel,
    host: HostModel,
    botId: String,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
    dispatched: Boolean,
    index: CardWorkIndex,
    batch: HomeProject? = null,
) {
    val language = LocalLanguageVersion.current
    val state by host.state.collectAsState()
    val paired = host.isPairedBotHomeHost && state.isPairedBotHomeHost
    val bot = state.bot(botId)?.takeIf { paired }
    val online = state.effectiveLinkVisual() == HostLinkVisual.Online
    val scope = rememberCoroutineScope()
    val screenId = remember(host.id, botId) { UUID.randomUUID() }
    if (paired) {
        DisposableEffect(host, botId) {
            host.botAppear(screenId, botId, null)
            onDispose { host.botDisappear(screenId) }
        }
        LaunchedEffect(host, botId, online) { if (online) host.refreshBot(botId) }
    }
    if (bot == null) {
        CardListPage {
            CardListHeader(YuyuStrings.t("Bot"), state.name, onBack) {}
            ListMessage(YuyuStrings.t("Bot not found"))
        }
        return
    }
    val keep = rememberSaveableStateHolder()
    var detail by rememberSaveable(host.id, botId) { mutableStateOf<BotDetail?>(null) }
    val closeDetail = { detail = null }
    BackHandler(detail != null, onBack = closeDetail)
    keep.SaveableStateProvider(detail?.name ?: "lists") {
        when (detail) {
            BotDetail.Bot -> BotPageScreen(app, host, botId, onNavigate, closeDetail)
            BotDetail.Record -> BotWorkRecordScreen(app, host, botId, onNavigate, closeDetail)
            null -> {
                var creating by remember { mutableStateOf(false) }
                BotLists(
                    app, HomeBotItem(host, state, bot), onNavigate, onBack, dispatched, index, batch,
                    onDetails = { detail = it }, creating = creating,
                    onCreate = {
                        if (online && !creating) {
                            creating = true
                            scope.launch {
                                try {
                                    host.newBotChat(bot.id)
                                        .onSuccess { onNavigate(AppRoute.BotChat(host.id, bot.id, it.chatId)) }
                                        .onFailure { app.showToast(it.message ?: YuyuStrings.t("Failed to start chat")) }
                                } finally {
                                    creating = false
                                }
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun BotLists(
    app: AppModel,
    owner: HomeBotItem,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
    dispatched: Boolean,
    index: CardWorkIndex,
    batch: HomeProject?,
    onDetails: (BotDetail) -> Unit,
    creating: Boolean,
    onCreate: () -> Unit,
) {
    val host = owner.host
    val showComputerPlace by app.state.collectSliceAsState { it.showsComputerPinPlace() }
    val state = owner.hostState
    val bot = owner.bot
    val online = state.effectiveLinkVisual() == HostLinkVisual.Online
    val now = listClock()
    val language = LocalLanguageVersion.current
    val work = remember(index, owner.key, batch?.id) {
        val rows = if (batch != null) index.byProject[batch.id].orEmpty().filter { it.bot?.key == owner.key }
        else index.byBot[owner.key].orEmpty() + index.byProject.values.flatten().filter { it.bot?.key == owner.key }
        rows.distinctBy { it.key }.sortedByDescending { it.node.updatedAt }
    }
    val archivedWork = remember(index, batch, owner.key) {
        if (batch == null) emptyList() else {
            val snapshots = buildBotHomeHostSnapshots(index.hostStates)
            batch.hostState.archivedSessions.filter { session ->
                val project = index.projects["${batch.host.id}/${session.projectPath}"]
                    ?: session.projectOwner?.let { index.projects["${batch.host.id}/$it"] }
                session.prepared == null && session.isBotWorkListedInProject(bot) && project?.id == batch.id &&
                    session.bot?.botId == bot.id && resolveBotHomeHost(batch.host.id, session.bot, snapshots) == host.id
            }
        }
    }
    var showArchivedWork by rememberSaveable { mutableStateOf(false) }
    val byId = remember(state.sessions) { state.sessions.associateBy { it.id } }
    val chats = remember(bot) { bot.allChats.distinctBy { it.id } }
    val nodes = remember(owner, chats) {
        val tree = state.botChildren()
        chats.associate { chat ->
            val base = HomeNode(host, state, byId[chat.sessionId])
            chat.id to if (chat.archived) base else base.withBotChildren(tree)
        }
    }
    val active = remember(chats) { chats.filterNot { it.archived } }
    val archived = remember(chats) { chats.filter { it.archived } }
    val openTotal = maxOf(bot.openChatCount, active.size)
    val archivedTotal = maxOf(bot.archivedChatCount, archived.size)
    val main = bot.defaultChat?.id
    val protectedId = active.singleOrNull()?.takeIf { openTotal == 1 && it.sessionId == null }?.id
    var tab by rememberSaveable { mutableStateOf(if (dispatched) ChatTab.Dispatched else ChatTab.Chats) }
    var query by rememberSaveable { mutableStateOf("") }
    var menu by remember { mutableStateOf(false) }
    var selecting by rememberSaveable { mutableStateOf(false) }
    var selected by rememberSaveable { mutableStateOf(listOf<String>()) }
    var expanded by rememberSaveable { mutableStateOf(listOf<String>()) }
    var expandedSettled by rememberSaveable { mutableStateOf(false) }
    val swipe = remember { mutableStateOf<String?>(null) }
    val scroll = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var rename by remember { mutableStateOf<BotChat?>(null) }
    var deleting by remember { mutableStateOf(listOf<BotChat>()) }
    val current = if (tab == ChatTab.Archived) archived else active
    val currentTotal = if (tab == ChatTab.Archived) archivedTotal else openTotal
    val showSearch = tab.showsSearch(currentTotal)
    val pagesLoader = rememberBotChatPagesLoader(
        host = host,
        hostState = state,
        bot = bot,
        archived = tab == ChatTab.Archived,
        enabled = tab != ChatTab.Dispatched && !busy,
        online = online,
    )
    val morePages = tab != ChatTab.Dispatched && bot.chatCursor(archived = tab == ChatTab.Archived) != null
    val shown = remember(current, byId, nodes, query, bot, language) {
        val needle = query.trim()
        current.filter { chat ->
            needle.isEmpty() || chatDisplayTitle(chat, bot, byId).contains(needle, true) ||
                (chat.sessionId != null && nodes.getValue(chat.id).matches(needle)) ||
                (chat.id == main && YuyuStrings.t("Main chat").contains(needle, true)) ||
                chatPreviewText(chat, byId).contains(needle, true) || chat.channel?.chatTitle?.contains(needle, true) == true
        }.sortedByDescending { it.updatedAt }
    }
    val questions = index.questions
    val chatSections = remember(shown, main, nodes, now, questions) {
        sessionListSections(shown.map { chat ->
            val node = nodes.getValue(chat.id)
            val waiting = !chat.archived && questions.forChat(owner, chat, chat.id == main).isNotEmpty()
            SessionListEntry(
                chat, ProjectSessionOrder.day(chat.updatedAt, now), waiting,
                !chat.archived && node.cardRunning(waiting),
                main = !chat.archived && chat.id == main,
            )
        })
    }
    val workSections = remember(work, query, now, batch?.id) {
        val needle = query.trim()
        sessionListSections(work.filter { row ->
            row.node.matches(needle) || row.project?.displayName?.contains(needle, true) == true
        }.map { row ->
            val n = row.node
            SessionListEntry(
                row, ProjectSessionOrder.day(n.updatedAt, now), row.waiting > 0, row.running > 0,
                project = if (batch == null) row.project?.id ?: "${n.host.id}/:none" else null,
            )
        })
    }
    val workTab = tab == ChatTab.Dispatched
    val activeSections = if (workTab) workSections else chatSections
    val resolvedExpansion = remember(activeSections, expanded, expandedSettled, query) {
        SectionExpansionState(expanded, expandedSettled).resolveDefault(
            sections = activeSections.keys.toList(),
            searching = query.isNotBlank(),
        )
    }
    SideEffect {
        if (resolvedExpansion.expanded != expanded) expanded = resolvedExpansion.expanded
        if (resolvedExpansion.settled != expandedSettled) expandedSettled = resolvedExpansion.settled
    }
    val selection = remember(selected) { selected.toSet() }
    val chosen = remember(shown, selection, protectedId) { shown.filter { it.id in selection && it.id != protectedId } }
    val chosenWork = remember(workSections, selection) { workSections.values.flatten().filter { it.key in selection } }
    val count = if (workTab) chosenWork.size else chosen.size
    fun select(enabled: Boolean) {
        selecting = enabled
        selected = emptyList()
        swipe.value = null
    }
    fun toggle(key: String) {
        selected = if (key in selected) selected - key else selected + key
    }
    fun change(action: ChatChange, targets: List<BotChat>, title: String = "") {
        if (busy || !online || targets.isEmpty()) return
        busy = true
        app.launchPersistentAction {
            try {
                applyChatChange(app, owner, action, targets, title)
                select(false)
            } finally {
                busy = false
            }
        }
    }
    BackHandler(selecting) { select(false) }
    LaunchedEffect(scroll.isScrollInProgress) { if (scroll.isScrollInProgress) swipe.value = null }
    CardListPage {
        CardListHeader(
            title = when {
                selecting -> YuyuStrings.tf("%lld selected", count)
                batch != null -> YuyuStrings.tf("Dispatched by %@", bot.name)
                else -> bot.name
            },
            subtitle = if (batch == null) state.name else batch.displayName + " · " + batch.hostState.name,
            onBack = { if (selecting) select(false) else onBack() },
            mark = { BotAvatarView(bot.avatar, bot.name, 20.dp) },
            onTitle = { menu = true },
            titleMenu = {
                DropdownMenu(menu, { menu = false }) {
                    ListMenuItem(YuyuStrings.t("Open Bot")) { menu = false; onDetails(BotDetail.Bot) }
                    ListMenuItem(YuyuStrings.t("Work record")) { menu = false; onDetails(BotDetail.Record) }
                }
            },
        ) {
            if (batch == null || selecting) {
                CardListButton(
                    YuyuStrings.t(if (selecting) "Done" else "Select"), enabled = selecting || (online && !busy),
                ) { select(!selecting) }
            } else {
                var more by remember { mutableStateOf(false) }
                CardListButton(YuyuStrings.t("More"), icon = YuyuIcon.More) { more = true }
                DropdownMenu(more, { more = false }) {
                    ListMenuItem(YuyuStrings.t("Select"), online && !busy) { more = false; select(true) }
                    ListMenuItem(YuyuStrings.t("Open Bot")) { more = false; onDetails(BotDetail.Bot) }
                    ListMenuItem(YuyuStrings.t("Work record")) { more = false; onDetails(BotDetail.Record) }
                }
            }
        }
        if (batch == null) {
            ChatTabs(tab, openTotal, work.size, archivedTotal) { next ->
                if (next != tab) {
                    select(false)
                    tab = next
                    expanded = emptyList()
                    expandedSettled = false
                    query = ""
                    scope.launch { scroll.scrollToItem(0) }
                }
            }
        }
        if (!online) ListMessage(YuyuStrings.tf("%@ is offline · Read-only until reconnected", state.name))
        if (workTab) {
            for (name in work.map { it.node }.filter {
                it.host.id != host.id && it.hostState.effectiveLinkVisual() != HostLinkVisual.Online
            }.map { it.hostState.name }.distinct()) {
                ListMessage(YuyuStrings.tf("%@ is offline · Read-only until reconnected", name))
            }
        }
        LazyColumn(
            state = scroll, modifier = Modifier.fillMaxWidth().weight(1f),
            contentPadding = PaddingValues(vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (showSearch) cardInsetItem("search") {
                CardSearch(
                    query,
                    if (workTab) YuyuStrings.tf("Search ^[%lld session](inflect: true)", work.size)
                    else YuyuStrings.tf("Search ^[%lld chat](inflect: true)", currentTotal),
                ) { query = it }
            }
            if (workTab) {
                if (workSections.isEmpty()) cardInsetItem("empty") {
                    ListMessage(YuyuStrings.t(if (query.isBlank()) "No dispatched work yet" else "No matching sessions"))
                }
                cardSections(
                    workSections, resolvedExpansion.expanded,
                    { expanded = it; expandedSettled = true }, query.isNotBlank(), { it.key },
                    projectLabel = { row -> row.project?.displayName ?: YuyuStrings.t("No project") },
                ) { row ->
                    CardSessionRow(
                        app, row.node, questions.forNode(row.node), now, onNavigate, swipe, showComputerPlace, bot, showBotBadge = false,
                        suffix = if (batch == null) row.project?.displayName ?: YuyuStrings.t("No project") else null,
                        chosen = if (selecting) row.key in selected else null,
                        onSelect = { toggle(row.key) },
                    )
                }
                if (batch != null && archivedWork.isNotEmpty() && query.isBlank() && !selecting) {
                    cardInsetItem("archived") {
                        SectionLabel(YuyuStrings.t("Archived sessions"), archivedWork.size, expanded = showArchivedWork) {
                            showArchivedWork = !showArchivedWork
                        }
                    }
                    if (showArchivedWork) items(archivedWork, key = { "archived/${it.id}" }) { session ->
                        HomeSessionCard(
                            modifier = Modifier.padding(horizontal = 12.dp),
                            title = session.displayTitle,
                            subtitle = formatCardTime(session.archivedAt ?: session.updatedAt, now),
                            agentId = session.agentId.ifBlank { bot.agentId },
                            onClick = { onNavigate(AppRoute.Session(SessionRef(batch.host.id, session.id))) },
                        )
                    }
                }
            } else {
                if (chatSections.isEmpty()) cardInsetItem("empty") {
                    ListMessage(YuyuStrings.t(if (!showSearch || query.isBlank()) "Nothing here yet" else "No matching chats"))
                }
                cardSections(
                    chatSections, resolvedExpansion.expanded,
                    { expanded = it; expandedSettled = true }, query.isNotBlank(), { it.id },
                ) { chat ->
                    BotListChatRow(
                        owner, chat, byId, nodes.getValue(chat.id),
                        questions.forChat(owner, chat, chat.id == main), now, swipe,
                        onSession = { sid ->
                            onNavigate(AppRoute.Session(SessionRef(host.id, sid)))
                        },
                        enabled = online && !busy, protectedChat = chat.id == protectedId,
                        chosen = if (selecting) chat.id in selected else null,
                        onClick = {
                            if (!selecting) onNavigate(AppRoute.BotChat(host.id, bot.id, chat.id))
                            else if (chat.id != protectedId) toggle(chat.id)
                        },
                        onChange = { action ->
                            when (action) {
                                ChatChange.Rename -> rename = chat
                                ChatChange.Delete -> deleting = listOf(chat)
                                else -> change(action, listOf(chat))
                            }
                        },
                    )
                }
                if (morePages) {
                    cardInsetItem("bot_chat_pages_footer") {
                        BotChatPagesFooterCard(
                            listedCount = current.size,
                            totalCount = currentTotal,
                            state = pagesLoader,
                        )
                    }
                }
            }
        }
        if (!selecting) {
            CardComposeButton(YuyuStrings.tf("Start a new chat with %@", bot.name), bot.agentId, online && !creating, onCreate)
        } else {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                CardListButton(YuyuStrings.t("Select all")) {
                    selected = if (workTab) workSections.values.flatten().map { it.key }
                    else shown.mapNotNull { it.id.takeUnless { id -> id == protectedId } }
                }
                if (workTab) {
                    CardListButton(
                        YuyuStrings.t("Mark as unread"),
                        enabled = chosenWork.isNotEmpty() && chosenWork.all { it.node.host.isOnline },
                    ) {
                        chosenWork.forEach { it.node.host.markSessionUnread(it.node.parentId, true) }
                        select(false)
                    }
                } else {
                    val enabled = online && chosen.isNotEmpty() && !busy
                    val restore = tab == ChatTab.Archived
                    CardListButton(YuyuStrings.t(if (restore) "Restore" else "Archive"), enabled) {
                        change(if (restore) ChatChange.Restore else ChatChange.Archive, chosen)
                    }
                    CardListButton(YuyuStrings.t("Delete"), enabled, YuyuIcon.Trash) { deleting = chosen }
                }
            }
        }
    }
    rename?.let { chat ->
        ListRenameDialog(
            YuyuStrings.t("Rename chat"), chatDisplayTitle(chat, bot, byId), online && !busy, { rename = null },
        ) {
            rename = null
            change(ChatChange.Rename, listOf(chat), it)
        }
    }
    if (deleting.isNotEmpty()) {
        ListConfirmDialog(
            if (deleting.size == 1) YuyuStrings.t("Delete chat?") else YuyuStrings.tf("Delete %lld chats?", deleting.size),
            deleting.joinToString("\n") { YuyuStrings.tf("This permanently deletes “%@”.", chatDisplayTitle(it, bot, byId)) },
            YuyuStrings.t("Delete"), online && !busy, { deleting = emptyList() },
        ) {
            change(ChatChange.Delete, deleting)
            deleting = emptyList()
        }
    }
}

@Composable
private fun ChatTabs(current: ChatTab, chats: Int, work: Int, archived: Int, onChange: (ChatTab) -> Unit) {
    val colors = Palette.colors
    val measurer = rememberTextMeasurer()
    val countStyle = LocalTextStyle.current.copy(fontSize = 14.sp)
    val gap = 5.dp
    val gapPx = with(LocalDensity.current) { gap.roundToPx() }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp).clip(RoundedCornerShape(12.dp))
            .background(colors.selected).selectableGroup().padding(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChatTab.entries.forEach { tab ->
            val count = when (tab) {
                ChatTab.Chats -> chats
                ChatTab.Dispatched -> work
                ChatTab.Archived -> archived
            }.toString()
            val selected = tab == current
            val label = YuyuStrings.t(tab.label)
            val labelStyle = countStyle.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
            BoxWithConstraints(
                Modifier.weight(1f).clip(RoundedCornerShape(10.dp))
                    .then(if (selected) Modifier.background(colors.raised) else Modifier)
                    .selectable(selected, role = Role.Tab, onClick = { onChange(tab) })
                    .heightIn(min = 44.dp).padding(horizontal = 3.dp),
                contentAlignment = Alignment.Center,
            ) {
                val labelWidth = measurer.measure(label, labelStyle, softWrap = false, maxLines = 1).size.width
                val countWidth = measurer.measure(count, countStyle, softWrap = false, maxLines = 1).size.width
                val showCount = labelWidth + gapPx + countWidth <= constraints.maxWidth
                Row(
                    Modifier.clearAndSetSemantics { contentDescription = "$label $count" },
                    horizontalArrangement = Arrangement.spacedBy(gap),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        label, color = if (selected) colors.ink else colors.ink2, style = labelStyle,
                        maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis,
                    )
                    if (showCount) Text(count, style = countStyle, color = colors.ink3, maxLines = 1, softWrap = false)
                }
            }
        }
    }
}
