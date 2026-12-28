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
import com.anzhiyu.yuyucode.android.ui.common.PinActionRunner
import com.anzhiyu.yuyucode.android.ui.common.PinMenuDropdownEntry
import com.anzhiyu.yuyucode.android.ui.common.PinPlacesBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.PinSheetRequest
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import com.anzhiyu.yuyucode.android.ui.home.*
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.PinTargetKind
import com.anzhiyu.yuyucode.kit.model.buildPinMenuSpec

internal fun HomeNode.asker() =
    session?.takeIf { it.isWaitingUser } ?: askingSubagent ?: children.firstNotNullOfOrNull {
        // AskTarget uses this node's host. A remote step may share a local session ID.
        if (it.hostId.isNullOrBlank() || it.hostId == host.id) it.asking else null
    }

@Composable
internal fun nodeSubtitle(node: HomeNode, asks: List<WaitingRequestEntry>, now: Long): String {
    if (asks.isEmpty() && node.waitsOnBackground) node.session?.let { return BackgroundWords.of(it).orEmpty() }
    return CardHomeRow(
        key = node.stableListKey,
        title = node.title,
        agent = node.session?.agentId.orEmpty(),
        route = if (node.isTask) AppRoute.Task(TaskRef(node.host.id, node.parentId))
            else AppRoute.Session(SessionRef(node.host.id, node.parentId)),
        node = node,
        waiting = asks.size,
        request = asks.firstHeadline(),
        decides = asks.firstDecides(),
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
    asks: List<WaitingRequestEntry>,
    now: Long,
    onNavigate: (AppRoute) -> Unit,
    swipe: MutableState<String?>,
    showComputerPlace: Boolean,
    bot: BotView? = null,
    showBotBadge: Boolean = true,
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
    var showPinPlaces by remember { mutableStateOf(false) }
    val pinKind = when {
        task != null -> PinTargetKind.TASK
        session == null || session.parentId != null || session.isBotWork || session.isBotMain -> null
        session.scratch -> PinTargetKind.SCRATCH_SESSION
        else -> PinTargetKind.SESSION
    }
    val pinScope = session?.pinScope ?: task?.pinScope
    val pinSpec = remember(pinKind, node.pinnedAt, pinScope, showComputerPlace, node.hostState.supportsSidebarPins) {
        pinKind?.let {
            buildPinMenuSpec(it, node.pinnedAt != null, pinScope, showComputerPlace, node.hostState.supportsSidebarPins)
        }
    }
    fun pin(place: PinPlace?) {
        if (!host.isOnline || pinSpec == null) return
        if (session != null) PinActionRunner.pinSession(app, host, session.id, place, showComputerPlace, alwaysShowToast = true)
        if (task != null) PinActionRunner.pinTask(app, host, task.id, place, showComputerPlace, alwaysShowToast = true)
    }
    fun openPinPlaces() {
        when (pinSpec) {
            is PinMenuSpec.PlainToggle -> pin(if (pinSpec.isPinned) null else pinSpec.targetPlace)
            is PinMenuSpec.Places -> showPinPlaces = true
            null -> Unit
        }
    }
    fun unread() {
        if (!host.isOnline) return
        if (session != null) host.markSessionUnread(session.id, !session.isUnread)
        if (task != null) host.markTaskUnread(task.id, !task.unread)
    }
    fun archive() {
        if (!host.isOnline) return
        if (session != null) handleArchiveSessionRequest(app, host, session) { ask = it }
        if (task != null) host.archiveTask(task.id)
    }
    val interactive = online && chosen == null
    val readLabel = YuyuStrings.t(if (node.ownUnread) "Read (mark read)" else "Unread")
    HomeCardSwipe(
        key = node.stableListKey, opened = swipe, horizontalInset = 12.dp,
        leading = if (!interactive) emptyList() else listOfNotNull(
            SwipeRowAction(if (node.ownUnread) YuyuIcon.MailOpen else YuyuIcon.Mail, readLabel, colors.control, onClick = ::unread),
            if (pinSpec == null) null else SwipeRowAction(
                YuyuIcon.Pin, YuyuStrings.t("Pin"), colors.usageOrange, onClick = ::openPinPlaces,
            ),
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
                subtitle = listOfNotNull(nodeSubtitle(node, asks, now), suffix).joinToString(" · "),
                agent = agent,
                unread = node.isUnread,
                waiting = asks.size,
                running = node.cardRunning(asks.isNotEmpty()),
                nowMs = now,
                dispatchedBy = if (showBotBadge) bot else null,
                onSession = { onNavigate(AppRoute.Session(SessionRef(host.id, it))) },
                onStep = { child, id ->
                    val target = child.hostId?.takeIf { it.isNotBlank() } ?: host.id
                    if (target == host.id || app.hostById(target) != null) {
                        onNavigate(openChildSessionRoute(target, id))
                    } else {
                        onNavigate(AppRoute.Task(TaskRef(host.id, node.parentId)))
                    }
                },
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
                    showComputerPlace = showComputerPlace, onDismiss = { menu = false }, onNavigate = onNavigate,
                    onOpenPinPlaces = ::openPinPlaces, onPinDirect = ::pin,
                    onMarkReadToggle = ::unread, onRename = { rename = true }, onArchiveAll = ::archive,
                    onArchiveOnlyThis = { archiveSessionWithUndo(app, host, session, cascadeChildren = false) },
                    onDelete = { delete = true },
                )
                if (task != null) {
                    ListMenuItem(readLabel, online) { menu = false; unread() }
                    if (pinSpec != null) PinMenuDropdownEntry(
                        spec = pinSpec, enabled = online, onDismissParent = { menu = false },
                        onOpenPlaces = ::openPinPlaces, onPickPlace = ::pin, onUnpin = { pin(null) },
                    )
                    ListMenuItem(YuyuStrings.t("Archive"), online) { menu = false; archive() }
                    ListMenuItem(YuyuStrings.t("Delete…"), online) { menu = false; delete = true }
                }
            }
        }
    }
    if (showPinPlaces && online && pinSpec is PinMenuSpec.Places) {
        PinPlacesBottomSheet(
            request = PinSheetRequest(node.title, node.hostState.name, pinSpec, ::pin) { pin(null) },
            onDismiss = { showPinPlaces = false },
        )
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
