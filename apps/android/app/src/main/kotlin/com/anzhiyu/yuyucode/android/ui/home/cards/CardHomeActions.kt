package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.PopupProperties
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import com.anzhiyu.yuyucode.android.ui.common.YuyuDialogTextField
import com.anzhiyu.yuyucode.android.ui.home.HomeSessionContextMenuItems
import com.anzhiyu.yuyucode.android.ui.home.archiveSessionWithUndo
import com.anzhiyu.yuyucode.android.ui.home.homeDragVisual
import com.anzhiyu.yuyucode.android.ui.home.inPlaceHoldDragProject

private enum class ChatPrompt { Rename, Delete }

@Composable
internal fun CardHomeControls(
    row: CardHomeRow,
    state: CardHomeState,
    modifier: Modifier,
    dragSpec: CardRowDragSpec? = null,
    onPrimaryTap: (() -> Unit)? = null,
    content: @Composable (onOpen: () -> Unit, onLongClick: (() -> Unit)?, gesture: Modifier?) -> Unit,
) {
    val app = state.app
    val actions = state.actions
    val host = row.node.host
    val session = row.node.session
    val task = row.node.task
    val chat = row.chat
    val bot = row.bot?.bot
    val online = host.isOnline
    val colors = Palette.colors
    val pinned = row.node.pinnedAt != null
    val unread = row.node.ownUnread || chat?.unread == true
    val canRemove = chat == null || (bot != null && (chat.sessionId != null || bot.allChats.count { !it.archived } > 1))
    var menu by remember(row.key) { mutableStateOf(false) }
    var holding by remember(row.key) { mutableStateOf(false) }
    var prompt by remember(row.key) { mutableStateOf<ChatPrompt?>(null) }

    fun report(error: Throwable) = app.showToast(error.message ?: YuyuStrings.t("Action failed"))
    fun archive() {
        if (!host.isOnline || !canRemove) return
        when {
            chat != null && bot != null -> app.launchPersistentAction {
                host.archiveBotChat(bot.id, chat.id)
                    .onSuccess {
                        app.showAsyncToast(YuyuStrings.t("Chat archived"), YuyuStrings.t("Undo")) {
                            host.restoreBotChat(bot.id, chat.id).onFailure(::report)
                        }
                    }
                    .onFailure(::report)
            }
            task != null -> host.archiveTask(task.id)
            session != null -> actions.archive(host, session)
        }
    }
    fun delete() {
        if (!host.isOnline || !canRemove) return
        when {
            chat != null -> prompt = ChatPrompt.Delete
            session != null -> actions.delete(host, session)
            task != null -> actions.deleteTask(host, task)
        }
    }
    fun mark() {
        if (!host.isOnline) return
        if (session != null) host.markSessionUnread(session.id, !unread)
        if (task != null) host.markTaskUnread(task.id, !unread)
    }
    val canPin = task != null || (session != null && session.parentId == null && !session.isBotWork &&
        (chat != null || !session.isBotMain))
    fun pin() {
        if (!host.isOnline || !canPin) return
        when {
            task != null -> actions.openPinTask(host, task)
            session != null && chat != null -> host.togglePinSession(session.id, !pinned)
            session != null -> actions.openPinSession(host, session)
        }
    }
    val single = row.batch.isEmpty()
    val editable = online && single
    val leading = if (!editable || (session == null && task == null)) emptyList() else listOfNotNull(
        SwipeRowAction(
            if (unread) YuyuIcon.MailOpen else YuyuIcon.Mail,
            YuyuStrings.t(if (unread) "Read (mark read)" else "Unread"), colors.control, onClick = ::mark,
        ),
        if (canPin) SwipeRowAction(
            if (pinned && chat != null) YuyuIcon.Unpin else YuyuIcon.Pin,
            YuyuStrings.t(if (pinned && chat != null) "Unpin" else "Pin"), colors.info, onClick = ::pin,
        ) else null,
    )
    val erase = if (editable && canRemove) SwipeRowAction(
        YuyuIcon.Trash, YuyuStrings.t("Delete"), colors.danger, onClick = ::delete,
    ) else null
    val store = if (editable && canRemove) SwipeRowAction(
        YuyuIcon.Archive, YuyuStrings.t("Archive"), colors.info, onClick = ::archive,
    ) else null

    val liftModifier = if (dragSpec != null) {
        modifier.homeDragVisual(row.key, state.reorder, cornerRadius = 18.dp, horizontalInset = 12.dp)
    } else {
        modifier
    }

    HomeCardSwipe(
        key = row.key,
        opened = state.opened,
        leading = leading,
        delete = erase,
        archive = store,
        modifier = liftModifier,
        horizontalInset = 12.dp,
        dragBlocked = { state.reorder.draggingItemKey != null || state.reorder.holdingItemKey != null },
        provideActionsToChild = dragSpec != null,
    ) { close ->
        val openAction: () -> Unit = {
            if (!close()) {
                if (onPrimaryTap != null) onPrimaryTap() else actions.navigate(row.route)
            }
        }
        val canShowMenu = single || row.batch.isNotEmpty()
        val longPressAction: (() -> Unit)? = if (!canShowMenu) null else ({ close(); menu = true })
        val gesture: Modifier? = if (dragSpec == null) null else Modifier.inPlaceHoldDragProject(
            itemKey = row.key,
            groupKey = dragSpec.groupKey,
            groupItemKeys = dragSpec.groupItemKeys,
            dragEnabled = dragSpec.dragEnabled,
            reorderState = state.reorder,
            onTap = openAction,
            onLongPressMenu = {
                close()
                if (canShowMenu) menu = true
            },
            onCommit = dragSpec.onCommit,
            onAccessibilityStep = dragSpec.onAccessibilityStep,
            canMoveUp = dragSpec.canMoveUp,
            canMoveDown = dragSpec.canMoveDown,
            onDismissMenu = { menu = false },
            onHoldChanged = { holding = it },
            applyLiftVisuals = false,
        )
        content(openAction, longPressAction, gesture)
        if (menu) DropdownMenu(
            expanded = true,
            onDismissRequest = { menu = false },
            properties = PopupProperties(focusable = !holding),
        ) {
            if (!single && row.batch.isNotEmpty()) {
                DropdownMenuItem(
                    text = { Text(YuyuStrings.tf("All ^[%lld session](inflect: true)", row.batch.size), color = colors.ink) },
                    leadingIcon = { YuyuIconView(YuyuIcon.ChevronRight, tint = colors.ink) },
                    onClick = { menu = false; actions.navigate(row.route) },
                )
            } else if (session != null && chat == null) {
                HomeSessionContextMenuItems(
                    app = app, host = host, session = session, hasKids = row.node.children.isNotEmpty(),
                    online = online, onDismiss = { menu = false }, onNavigate = actions.navigate,
                    showComputerPlace = actions.showComputerPlace, onOpenPinPlaces = ::pin,
                    onPinDirect = { actions.pinSession(host, session, it) },
                    onMarkReadToggle = ::mark, onRename = { actions.rename(host, session) },
                    onArchiveAll = ::archive, onArchiveOnlyThis = { archiveSessionWithUndo(app, host, session, false) },
                    onDelete = ::delete,
                )
            } else {
                if (chat != null && bot != null) {
                    DropdownMenuItem(
                        text = { Text(YuyuStrings.t("Rename chat"), color = colors.ink) }, enabled = online,
                        leadingIcon = { YuyuIconView(YuyuIcon.Edit, tint = colors.ink) },
                        onClick = { menu = false; prompt = ChatPrompt.Rename },
                    )
                    if (chat.isDefaultCandidate && !bot.isDefaultChat(chat)) {
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Set as default chat"), color = colors.ink) }, enabled = online,
                            leadingIcon = { YuyuIconView(YuyuIcon.Chat, tint = colors.ink) },
                            onClick = {
                                menu = false
                                app.launchPersistentAction { host.setBotDefaultChat(bot.id, chat.id).onFailure(::report) }
                            },
                        )
                    }
                }
                for (action in leading + listOfNotNull(store, erase)) {
                    DropdownMenuItem(
                        text = { Text(action.label, color = action.backgroundColor) },
                        leadingIcon = { YuyuIconView(action.icon, tint = action.backgroundColor) },
                        onClick = { menu = false; action.onClick() },
                    )
                }
            }
        }
    }

    if (prompt != null && chat != null && bot != null) {
        val rename = prompt == ChatPrompt.Rename
        var text by remember(chat.id) { mutableStateOf(chat.title) }
        AlertDialog(
            onDismissRequest = { prompt = null },
            title = { Text(YuyuStrings.t(if (rename) "Rename chat" else "Delete chat?")) },
            text = {
                if (rename) {
                    YuyuDialogTextField(
                        value = text, onValueChange = { text = it },
                        placeholder = YuyuStrings.t("Chat title"), singleLine = true,
                    )
                } else Text(YuyuStrings.tf("This permanently deletes “%@”.", row.title))
            },
            dismissButton = { TextButton(onClick = { prompt = null }) { Text(YuyuStrings.t("Cancel")) } },
            confirmButton = {
                TextButton(
                    enabled = online && (if (rename) text.isNotBlank() else canRemove),
                    onClick = {
                        prompt = null
                        app.launchPersistentAction {
                            if (rename) host.renameBotChat(bot.id, chat.id, text.trim()).onFailure(::report)
                            else host.deleteBotChat(bot.id, chat.id).onFailure(::report)
                        }
                    },
                ) {
                    Text(YuyuStrings.t(if (rename) "Save" else "Delete"), color = if (rename) colors.control else colors.danger)
                }
            },
        )
    }
}
