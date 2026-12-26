package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.*
import com.anzhiyu.yuyucode.android.system.BackgroundWords
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.SwipeRevealRow
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import com.anzhiyu.yuyucode.android.ui.home.*
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.StepState

internal fun HomeNode.asker() =
    session?.takeIf { it.isWaitingUser } ?: askingSubagent ?: children.firstNotNullOfOrNull { it.asking }

@Composable
internal fun nodeSubtitle(node: HomeNode, requests: RequestStore.Snapshot, now: Long): String {
    val asker = node.asker()
    val request = asker?.let { requests.waitingRequestsFor(node.host.id, it.id).firstOrNull() }
    val suggestion = asker?.let { requests.suggestionFor(node.host.id, it.id) }
    if (node.waitsOnBackground) node.session?.let { return BackgroundWords.of(it).orEmpty() }
    return CardHomeRow(
        key = node.stableListKey,
        title = node.title,
        agent = node.session?.agentId.orEmpty(),
        route = AppRoute.Session(SessionRef(node.host.id, node.parentId)),
        node = node,
        waiting = node.requestsCount,
        request = when {
            suggestion != null -> YuyuStrings.tf("Suggests a workflow: %@", suggestion.title ?: suggestion.task)
            request != null -> requestHeadline(request)
            else -> null
        },
    ).subtitle(now)
}

@Composable
internal fun selectionBorder(chosen: Boolean): Modifier =
    Modifier.semantics { selected = chosen }.then(
        if (chosen) Modifier.border(2.dp, Palette.colors.control, RoundedCornerShape(18.dp)) else Modifier,
    )

@Composable
internal fun CardSessionRow(
    app: AppModel,
    node: HomeNode,
    requests: RequestStore.Snapshot,
    now: Long,
    onNavigate: (AppRoute) -> Unit,
    swipe: MutableState<String?>,
    bot: BotView? = null,
    suffix: String? = null,
    chosen: Boolean? = null,
    onSelect: () -> Unit = {},
) {
    val host = node.host
    val online = node.hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val session = node.session
    val task = node.task
    val colors = Palette.colors
    var menu by remember { mutableStateOf(false) }
    var rename by remember { mutableStateOf(false) }
    var delete by remember { mutableStateOf(false) }
    var ask by remember { mutableStateOf<ArchiveSessionAsk?>(null) }
    val pinned = node.pinnedAt != null
    val pinLabel = YuyuStrings.t(if (pinned) "Unpin" else "Pin")
    fun pin() {
        if (session != null) host.togglePinSession(session.id, !pinned)
        if (task != null) host.togglePinTask(task.id, !pinned)
    }
    fun unread() {
        if (session != null) host.markSessionUnread(session.id, !session.isUnread)
    }
    fun archive() {
        if (session != null) handleArchiveSessionRequest(app, host, session) { ask = it }
        if (task != null) {
            host.archiveTask(task.id)
            app.showToast(YuyuStrings.t("Archived"), actionLabel = YuyuStrings.t("Undo"), onAction = {
                host.archiveTask(task.id, false)
            })
        }
    }
    val interactive = online && chosen == null
    SwipeRevealRow(
        itemKey = node.stableListKey, openedKey = swipe.value, onOpenedKeyChange = { swipe.value = it },
        actionWidth = 62.dp,
        leadingActions = if (!interactive) emptyList() else buildList {
            add(SwipeRowAction(if (pinned) YuyuIcon.Unpin else YuyuIcon.Pin, pinLabel, colors.usageOrange, onClick = ::pin))
            if (session != null) add(
                SwipeRowAction(
                    YuyuIcon.CheckDouble, YuyuStrings.t(if (session.isUnread) "Read (mark read)" else "Unread"),
                    colors.control, onClick = ::unread,
                ),
            )
        },
        trailingActions = if (!interactive) emptyList() else listOf(
            SwipeRowAction(YuyuIcon.Archive, YuyuStrings.t("Archive"), colors.info, onClick = ::archive),
            SwipeRowAction(YuyuIcon.Trash, YuyuStrings.t("Delete"), colors.danger, onClick = { delete = true }),
        ),
    ) { revealed, close ->
        Box {
            val agent = session?.agentId ?: task?.steps?.firstNotNullOfOrNull { it.agentId }.orEmpty()
            val failed = session?.endedReason == LastTurn.Reason.FAILED || session?.endedReason == LastTurn.Reason.LIMIT
            HomeSessionCard(
                title = node.title,
                subtitle = listOfNotNull(nodeSubtitle(node, requests, now), suffix).joinToString(" · "),
                agentId = agent,
                unread = node.isUnread,
                waiting = if (node.needsYou) node.requestsCount.coerceAtLeast(1) else 0,
                running = node.running,
                failed = failed && !node.running,
                modifier = if (chosen != null) selectionBorder(chosen) else Modifier,
                mark = { HomeMarkTile(agent, botAvatar = bot?.avatar, botName = bot?.name.orEmpty()) },
                onClick = {
                    when {
                        revealed || swipe.value != null -> { close(); swipe.value = null }
                        chosen != null -> onSelect()
                        session != null -> onNavigate(AppRoute.Session(SessionRef(host.id, session.id)))
                        task != null -> onNavigate(AppRoute.Task(TaskRef(host.id, task.id)))
                    }
                },
                onLongClick = if (chosen == null) ({ menu = true }) else null,
            )
            if (menu) DropdownMenu(expanded = true, onDismissRequest = { menu = false }) {
                if (session != null) HomeSessionContextMenuItems(
                    app, host, session, node.children.isNotEmpty(), online,
                    onDismiss = { menu = false }, onNavigate = onNavigate, onPinToggle = ::pin,
                    onMarkReadToggle = ::unread, onRename = { rename = true }, onArchiveAll = ::archive,
                    onArchiveOnlyThis = { archiveSessionWithUndo(app, host, session, cascadeChildren = false) },
                    onDelete = { delete = true },
                )
                if (task != null) {
                    ListMenuItem(pinLabel, online) { menu = false; pin() }
                    ListMenuItem(YuyuStrings.t("Archive"), online) { menu = false; archive() }
                    ListMenuItem(YuyuStrings.t("Delete…"), online) { menu = false; delete = true }
                }
            }
        }
    }
    ask?.let { if (online) ArchiveSessionConfirmSheet(ask = it, app = app, onDismiss = { ask = null }) }
    if (rename && session != null) {
        ListRenameDialog(YuyuStrings.t("Rename session"), session.title.orEmpty(), online, { rename = false }) {
            host.renameSession(session.id, it)
            rename = false
        }
    }
    if (delete) {
        ListConfirmDialog(
            YuyuStrings.t(if (task == null) "Delete session?" else "Delete task?"),
            YuyuStrings.tf("This permanently deletes \"%@\".", node.title),
            YuyuStrings.t("Delete"), online, { delete = false },
        ) {
            delete = false
            if (session != null) host.deleteSession(session.id)
            if (task != null) host.deleteTask(task.id)
        }
    }
}
