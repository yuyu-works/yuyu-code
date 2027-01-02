package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.PopupProperties
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.kit.model.BotChatOrder
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.moveBotChat
import com.anzhiyu.yuyucode.kit.model.reorderHome

/**
 * Mutable holder updated in `SideEffect` so drop callbacks always compute against the newest live
 * sections, lists, and Bot chat orders even when updates arrived mid-drag.
 */
internal class CardHomeLiveSnapshot {
    var sections: Map<String, CardHomeSection> = emptyMap()
    var lists: Map<String, CardList> = emptyMap()
    var botChatOrders: Map<String, BotChatOrder> = emptyMap()
}

/** Drag-to-reorder binding for a single card row inside a project or Bot section. */
@Stable
internal class CardRowDragSpec(
    val groupKey: String,
    val groupItemKeys: List<String>,
    val dragEnabled: Boolean,
    val onCommit: (fromIndex: Int, toIndex: Int, initial: List<String>, final: List<String>) -> Unit,
    val onAccessibilityStep: (delta: Int) -> Unit,
)

/**
 * Sessions/workflows/batches in a project can be dragged only when the host is online, finished
 * loading, not archived, not status-filtered, and supports `sessionSort`.
 */
internal fun canDragProjectSessions(section: CardHomeSection): Boolean {
    val item = section.project ?: return false
    if (section.filtered) return false
    if (item.project?.archivedAt != null) return false
    val state = item.hostState
    if (state.linkVisual != HostLinkVisual.Online || !item.host.isOnline || !state.loaded || state.sessionListPending) {
        return false
    }
    val rawSort = if (item.project == null) state.noProject?.sessionSort else item.project.sessionSort
    return rawSort != null
}

/** Non-main Bot chats can be dragged locally unless a status filter is active. */
internal fun canDragBotChats(section: CardHomeSection): Boolean =
    section.bot != null && !section.filtered

/** Pure calculation of the new custom session order after dropping a project row. */
internal fun computeProjectSessionDropOrder(
    section: CardHomeSection,
    list: CardList,
    fromIndex: Int,
    toIndex: Int,
    initialKeys: List<String>,
    finalKeys: List<String>,
): List<String>? {
    val item = section.project ?: return null
    val rawSort = (if (item.project == null) item.hostState.noProject?.sessionSort else item.project.sessionSort)
        ?: return null
    val movedKey = initialKeys.getOrNull(fromIndex) ?: return null
    val movedRow = list.byKey[movedKey] ?: return null

    val prevKey = finalKeys.getOrNull(toIndex - 1)
    val nextKey = finalKeys.getOrNull(toIndex + 1)
    val prevId = if (prevKey != null) {
        list.byKey[prevKey]?.itemId ?: return null
    } else null
    val nextId = if (prevKey == null) {
        (nextKey?.let { list.byKey[it]?.itemId }) ?: return null
    } else nextKey?.let { list.byKey[it]?.itemId }

    val shown = list.allKeys.mapNotNull { list.byKey[it]?.itemId }
    val follows = if (rawSort == SessionSort.CUSTOM) emptyMap() else {
        val sources = section.rows.filter { it.node.session != null }.mapTo(hashSetOf()) { it.node.parentId }
        buildMap {
            for (row in section.rows) {
                val run = row.node.task?.takeIf { it.isActiveWorkflowTask && !it.isPinned } ?: continue
                val sourceId = run.from?.sessionId ?: continue
                if (sourceId in sources) put(row.itemId, sourceId)
            }
        }
    }
    val saved = if (rawSort == SessionSort.CUSTOM) {
        if (item.project == null) item.hostState.noProject?.sessionOrder else item.project.sessionOrder
    } else null

    return reorderHome(
        shown = shown,
        moved = movedRow.itemId,
        prev = prevId,
        next = nextId,
        follows = follows,
        saved = saved,
    )
}

/**
 * Commits a project session drag: optimistic local update, a single `projects.setSessionSort` RPC,
 * rollback on failure, and an Undo toast when switching from a non-custom sort.
 */
internal suspend fun commitProjectSessionReorder(
    section: CardHomeSection,
    list: CardList,
    fromIndex: Int,
    toIndex: Int,
    initialKeys: List<String>,
    finalKeys: List<String>,
    onShowUndoToast: (message: String, actionLabel: String, onUndo: suspend () -> Unit) -> Unit,
): Boolean {
    if (!canDragProjectSessions(section)) return false
    val item = section.project ?: return false
    val rawSort = (if (item.project == null) item.hostState.noProject?.sessionSort else item.project.sessionSort)
        ?: return false
    val nextOrder = computeProjectSessionDropOrder(section, list, fromIndex, toIndex, initialKeys, finalKeys)
        ?: return false
    val projectPath = item.project?.path
    val host = item.host
    val result = host.saveSessionSortOrder(
        projectPath = projectPath,
        sort = SessionSort.CUSTOM,
        order = nextOrder,
    )
    val previous = result.getOrNull() ?: return false
    if (rawSort != SessionSort.CUSTOM) {
        val restoreSort = previous.first ?: rawSort
        val restoreOrder = previous.second ?: emptyList()
        onShowUndoToast(
            YuyuStrings.t("Switched to manual order"),
            YuyuStrings.t("Undo"),
        ) {
            host.saveSessionSortOrder(
                projectPath = projectPath,
                sort = restoreSort,
                order = restoreOrder,
            )
        }
    }
    return true
}

/** Convenience overload wired to [AppModel.showAsyncToast]. */
internal suspend fun commitProjectSessionReorder(
    app: AppModel,
    section: CardHomeSection,
    list: CardList,
    fromIndex: Int,
    toIndex: Int,
    initialKeys: List<String>,
    finalKeys: List<String>,
): Boolean = commitProjectSessionReorder(
    section = section,
    list = list,
    fromIndex = fromIndex,
    toIndex = toIndex,
    initialKeys = initialKeys,
    finalKeys = finalKeys,
    onShowUndoToast = { message, actionLabel, onUndo ->
        app.showAsyncToast(message, actionLabel, onUndo)
    },
)

/**
 * Computes and persists the device-local Bot chat order after dropping a non-main Bot chat.
 * Sends zero host RPCs; ignores drops targeting or moving the main chat or missing items.
 */
internal fun commitBotChatReorder(
    section: CardHomeSection,
    list: CardList,
    fromIndex: Int,
    toIndex: Int,
    initialKeys: List<String>,
    finalKeys: List<String>,
    currentOrder: BotChatOrder?,
    onSaveOrder: (BotChatOrder) -> Unit,
): Boolean {
    if (!canDragBotChats(section)) return false
    val botItem = section.bot ?: return false
    val mainId = botItem.bot.defaultChat?.id
    val movedKey = initialKeys.getOrNull(fromIndex) ?: return false
    val targetKey = initialKeys.getOrNull(toIndex) ?: return false
    val movedChat = list.byKey[movedKey]?.chat ?: return false
    val targetChat = list.byKey[targetKey]?.chat ?: return false
    if (movedChat.id == mainId || targetChat.id == mainId) return false
    if (finalKeys.indexOf(movedKey) == fromIndex) return false
    val listed = list.allKeys.mapNotNull { list.byKey[it]?.chat }
    val next = moveBotChat(
        listed = listed,
        id = movedChat.id,
        target = targetChat.id,
        before = currentOrder,
        idOf = { it.id },
        createdAtOf = { it.createdAt },
    ) ?: return false
    if (next == currentOrder) return false
    onSaveOrder(next)
    return true
}

/**
 * Long-press context menu for a Bot heading on CardHome with every action from BotPeekContextSheet.
 * Uses `focusable = false` while the finger is still holding so dragging dismisses the menu cleanly.
 */
@Composable
internal fun CardBotContextMenu(
    item: HomeBotItem,
    expanded: Boolean,
    online: Boolean,
    pinSpec: PinMenuSpec,
    focusable: Boolean,
    onDismiss: () -> Unit,
    onOpenBot: () -> Unit,
    onNewChat: () -> Unit,
    onOpenPinPlaces: () -> Unit,
    onPinDirect: (PinPlace?) -> Unit,
    onOpenTasks: () -> Unit,
    onTogglePause: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val colors = Palette.colors
    val bot = item.bot
    val pinEnabled = online || !item.hostState.supportsSidebarPins
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        properties = PopupProperties(focusable = focusable),
    ) {
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("Open Bot"), color = colors.ink) },
            leadingIcon = { YuyuIconView(YuyuIcon.Chat, size = 16.dp, tint = colors.ink) },
            onClick = { onDismiss(); onOpenBot() },
        )
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("New chat"), color = colors.ink) },
            leadingIcon = { YuyuIconView(YuyuIcon.NewSession, size = 16.dp, tint = colors.ink) },
            enabled = online,
            onClick = { onDismiss(); onNewChat() },
        )
        when (pinSpec) {
            is PinMenuSpec.PlainToggle -> DropdownMenuItem(
                text = { Text(YuyuStrings.t(if (pinSpec.isPinned) "Unpin" else "Pin"), color = colors.ink) },
                leadingIcon = { YuyuIconView(if (pinSpec.isPinned) YuyuIcon.Unpin else YuyuIcon.Pin, size = 16.dp, tint = colors.ink) },
                enabled = pinEnabled,
                onClick = { onDismiss(); onPinDirect(if (pinSpec.isPinned) null else pinSpec.targetPlace) },
            )
            is PinMenuSpec.Places -> DropdownMenuItem(
                text = { Text(YuyuStrings.t("Pin"), color = colors.ink) },
                leadingIcon = { YuyuIconView(YuyuIcon.Pin, size = 16.dp, tint = colors.ink) },
                enabled = pinEnabled,
                onClick = { onDismiss(); onOpenPinPlaces() },
            )
        }
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("Tasks"), color = colors.ink) },
            leadingIcon = { YuyuIconView(YuyuIcon.TaskDaily, size = 16.dp, tint = colors.ink) },
            onClick = { onDismiss(); onOpenTasks() },
        )
        DropdownMenuItem(
            text = { Text(YuyuStrings.t(if (bot.paused) "Resume" else "Pause"), color = colors.ink) },
            leadingIcon = { YuyuIconView(if (bot.paused) YuyuIcon.Play else YuyuIcon.Pause, size = 16.dp, tint = colors.ink) },
            enabled = online,
            onClick = { onDismiss(); onTogglePause() },
        )
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("Bot settings"), color = colors.ink) },
            leadingIcon = { YuyuIconView(YuyuIcon.Settings, size = 16.dp, tint = colors.ink) },
            enabled = online,
            onClick = { onDismiss(); onOpenSettings() },
        )
    }
}
