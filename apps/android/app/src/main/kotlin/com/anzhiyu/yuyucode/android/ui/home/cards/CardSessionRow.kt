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
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import com.anzhiyu.yuyucode.android.ui.home.*
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.kit.model.BotView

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
        route = if (node.isTask) AppRoute.Task(TaskRef(node.host.id, node.parentId))
            else AppRoute.Session(SessionRef(node.host.id, node.parentId)),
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
        if (!host.isOnline) return
        if (session != null) host.togglePinSession(session.id, !pinned)
        if (task != null) host.togglePinTask(task.id, !pinned)
    }
    fun unread() {
        if (!host.isOnline) return
        if (session != null) host.markSessionUnread(session.id, !session.isUnread)
        if (task != null) host.markTaskUnread(task.id, !task.unread)
    }
    fun archive() {
        if (!host.isOnline) return
        if (session != null) handleArchiveSessionRequest(app, host, session) { ask = it }
        if (task != null) {
            host.archiveTask(task.id)
            app.showToast(YuyuStrings.t("Archived"), actionLabel = YuyuStrings.t("Undo"), onAction = {
                host.archiveTask(task.id, false)
            })
        }
    }
    val interactive = online && chosen == null
    val readLabel = YuyuStrings.t(if (node.ownUnread) "Read (mark read)" else "Unread")
    HomeCardSwipe(
        key = node.stableListKey, opened = swipe,
        leading = if (!interactive) emptyList() else listOf(
            SwipeRowAction(if (node.ownUnread) YuyuIcon.MailOpen else YuyuIcon.Mail, readLabel, colors.control, onClick = ::unread),
            SwipeRowAction(if (pinned) YuyuIcon.Unpin else YuyuIcon.Pin, pinLabel, colors.usageOrange, onClick = ::pin),
        ),
        archive = if (!interactive) null else SwipeRowAction(
            YuyuIcon.Archive, YuyuStrings.t("Archive"), colors.violet, onClick = ::archive,
        ),
        delete = if (!interactive) null else SwipeRowAction(
            YuyuIcon.Trash, YuyuStrings.t("Delete"), colors.danger, onClick = { delete = true },
        ),
    ) { close ->
        Box {
            val agent = session?.agentId?.takeIf { it.isNotBlank() } ?: bot?.agentId
                ?: task?.steps?.firstNotNullOfOrNull { it.agentId }.orEmpty()
            CardSessionTree(
                node = node,
                title = node.title,
                subtitle = listOfNotNull(nodeSubtitle(node, requests, now), suffix).joinToString(" · "),
                agent = agent,
                unread = node.isUnread,
                waiting = if (node.needsYou) node.requestsCount.coerceAtLeast(1) else 0,
                running = node.running,
                nowMs = now,
                dispatchedBy = bot,
                onSession = { onNavigate(AppRoute.Session(SessionRef(host.id, it))) },
                modifier = if (chosen != null) selectionBorder(chosen) else Modifier,
                onOpen = {
                    if (!close()) when {
                        chosen != null -> onSelect()
                        session != null -> onNavigate(AppRoute.Session(SessionRef(host.id, session.id)))
                        task != null -> onNavigate(AppRoute.Task(TaskRef(host.id, task.id)))
                    }
                },
                onLongClick = if (chosen == null) ({ close(); menu = true }) else null,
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
                    ListMenuItem(readLabel, online) { menu = false; unread() }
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
