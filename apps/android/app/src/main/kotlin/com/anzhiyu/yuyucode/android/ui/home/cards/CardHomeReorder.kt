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
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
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
    val canMoveUp: Boolean = false,
    val canMoveDown: Boolean = false,
    val onCommit: (fromIndex: Int, toIndex: Int, initial: List<String>, final: List<String>) -> Unit,
    val onAccessibilityStep: (delta: Int) -> Unit,
)

/**
 * Project headings can only be dragged in manual ([HomeProjectSort.CUSTOM]) order. In Recent or
 * Name sort, long-pressing a project heading opens its menu without dragging.
 */
internal fun canDragProjectHeading(
    section: CardHomeSection,
    sort: HomeProjectSort,
    grouped: Boolean,
    online: Boolean,
    showComputerPlace: Boolean,
    bucketSize: Int,
): Boolean {
    if (bucketSize <= 1) return false
    val project = section.project ?: return false
    val folder = project.project ?: return false
    if (sort != HomeProjectSort.CUSTOM) return false
    if (project.isPinned && !(showComputerPlace && project.isPinnedOnComputer)) return false
    if (grouped && (!online || !folder.canMove)) return false
    return true
}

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

/** Map from active trailing workflow row key to its source session row key (empty in custom sort). */
internal fun projectFollowsByKey(section: CardHomeSection): Map<String, String> {
    val item = section.project ?: return emptyMap()
    val rawSort = if (item.project == null) item.hostState.noProject?.sessionSort else item.project.sessionSort
    if (rawSort == SessionSort.CUSTOM) return emptyMap()
    val sources = section.rows.filter { it.node.session != null }.associate { it.node.parentId to it.key }
    if (sources.isEmpty()) return emptyMap()
    return buildMap {
        for (row in section.rows) {
            val run = row.node.task?.takeIf { it.isActiveWorkflowTask && !it.isPinned } ?: continue
            val sourceKey = run.from?.sessionId?.let(sources::get) ?: continue
            put(row.key, sourceKey)
        }
    }
}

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
    val dropIndex = if (finalKeys.getOrNull(toIndex) == movedKey) toIndex else finalKeys.indexOf(movedKey)
    if (dropIndex < 0) return null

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
    val movedBlockIds = buildSet {
        add(movedRow.itemId)
        for ((child, lead) in follows) {
            if (lead == movedRow.itemId) add(child)
        }
    }

    // If the row right above the drop slot was archived mid-drag, walk upward to the nearest
    // surviving row outside moved's own block rather than aborting the drop.
    var prevId: String? = null
    for (i in (dropIndex - 1) downTo 0) {
        val candidate = list.byKey[finalKeys[i]]?.itemId ?: continue
        if (candidate !in movedBlockIds) {
            prevId = candidate
            break
        }
    }
    var nextId: String? = null
    for (i in (dropIndex + 1) until finalKeys.size) {
        val candidate = list.byKey[finalKeys[i]]?.itemId ?: continue
        if (candidate !in movedBlockIds) {
            nextId = candidate
            break
        }
    }
    if (prevId == null && nextId == null) return null

    val shown = list.allKeys.mapNotNull { list.byKey[it]?.itemId }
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
 * Uses the full on-screen order (`list.allKeys`) as the base on first drag, walks upward when a
 * neighbor above was archived mid-drag, and sends zero host RPCs.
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
    val movedChat = list.byKey[movedKey]?.chat ?: return false
    if (movedChat.id == mainId) return false
    val dropIndex = if (finalKeys.getOrNull(toIndex) == movedKey) toIndex else finalKeys.indexOf(movedKey)
    if (dropIndex < 0) return false
    if (finalKeys.indexOf(movedKey) == fromIndex) return false

    val listed = list.allKeys.mapNotNull { list.byKey[it]?.chat }
    val listedIds = listed.map { it.id }
    val rest = listedIds.filter { it != movedChat.id }

    // Walk upward from the drop slot to find the nearest surviving non-main chat above moved.
    var prevSurvivingId: String? = null
    for (i in (dropIndex - 1) downTo 0) {
        val candidate = list.byKey[finalKeys[i]]?.chat?.id ?: continue
        if (candidate != movedChat.id && candidate != mainId && candidate in rest) {
            prevSurvivingId = candidate
            break
        }
    }
    val destIndexInRest = if (prevSurvivingId != null) {
        rest.indexOf(prevSurvivingId) + 1
    } else {
        if (mainId != null && rest.firstOrNull() == mainId) 1 else 0
    }
    val targetId = listedIds.getOrNull(destIndexInRest) ?: return false
    if (targetId == mainId || targetId == movedChat.id) return false

    val next = moveBotChat(
        listed = listed,
        id = movedChat.id,
        target = targetId,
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
