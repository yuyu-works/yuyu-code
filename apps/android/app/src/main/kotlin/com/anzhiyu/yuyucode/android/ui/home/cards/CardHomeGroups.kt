package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.ui.common.DashedFolderMark
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState
import com.anzhiyu.yuyucode.android.ui.home.homeDragVisual
import com.anzhiyu.yuyucode.android.ui.home.inPlaceHoldDragProject
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import kotlinx.coroutines.launch

private fun CardHomeSection.bucket(): String = when {
    pinnedBot -> "pinned-bots"
    bot != null -> if (bot.hostState.isPersonalBot(bot.bot.id)) "personal" else "bots"
    project?.project == null -> "scratch"
    project.isPinnedGlobally -> "global-pins"
    project.isPinned -> "pinned"
    else -> "projects"
}

@Stable
internal data class CardSectionsOrder(
    val ordered: List<CardHomeSection>,
    val keysByBucket: Map<String, List<String>>,
)

private fun computeCardSectionsOrder(
    sections: List<CardHomeSection>,
    reorder: VerticalDragReorderState,
    parent: String,
): CardSectionsOrder {
    val ordered = sections.groupBy { it.bucket() }.flatMap { (bucket, rows) ->
        reorder.orderedForGroup("$parent:$bucket", rows) { it.key }
    }
    val keys = ordered.groupBy { it.bucket() }.mapValues { (_, rows) -> rows.map { it.key } }
    return CardSectionsOrder(ordered, keys)
}

@Composable
internal fun rememberCardSectionsOrders(
    sectionGroups: List<Pair<String, List<CardHomeSection>>>,
    reorder: VerticalDragReorderState,
): Map<String, CardSectionsOrder> {
    val activeGroupKey = reorder.activeGroupKey
    val workingOrder = reorder.workingOrder
    return remember(sectionGroups, reorder, activeGroupKey, workingOrder) {
        sectionGroups.associate { (parent, sections) ->
            parent to computeCardSectionsOrder(sections, reorder, parent)
        }
    }
}

internal fun LazyListScope.cardSections(sections: List<CardHomeSection>, state: CardHomeState, parent: String) {
    val order = state.sectionOrders[parent] ?: computeCardSectionsOrder(sections, state.reorder, parent)
    val ordered = order.ordered
    val keys = order.keysByBucket
    // Only collapse sections when dragging a Bot or Project heading, never when dragging a card row.
    val draggingHeadingKey = state.reorder.draggingItemKey?.takeIf {
        state.reorder.activeGroupKey?.startsWith("rows:") != true
    }
    fun open(section: CardHomeSection?): Boolean {
        if (section == null || section.rows.isEmpty() || draggingHeadingKey != null) return false
        return state.folds[section.key] ?: state.expanded[section.key] ?: state.lists[section.key]?.plan?.opensByItself ?: true
    }
    ordered.forEachIndexed { index, section ->
        val expanded = open(section)
        val above = ordered.getOrNull(index - 1)
        val below = ordered.getOrNull(index + 1)
        val joinTop = !expanded && section.project != null && above?.project != null && !open(above)
        val joinBottom = !expanded && section.project != null && below?.project != null && !open(below)
        val bucket = section.bucket()
        item(section.key, contentType = if (section.bot != null) "bot" else "folder") {
            Box(
                cardPlacement(state)
                    .padding(horizontal = 12.dp)
                    .padding(bottom = if (expanded || joinBottom) 0.dp else 8.dp)
                    .homeDragVisual(section.key, state.reorder, cornerRadius = 18.dp),
            ) {
                SectionHeading(
                    section, state, expanded, joinTop, joinBottom, "$parent:$bucket", keys.getValue(bucket),
                )
            }
        }
        val moved = if (expanded) section.project?.movedToRecord(state.record.since).orEmpty() else emptyList()
        if (section.project != null && moved.isNotEmpty()) item("moved:${section.key}", contentType = "moved") {
            Box(cardPlacement(state).padding(horizontal = 12.dp).padding(bottom = 8.dp)) {
                MovedToRecordCard(section.project, moved, onDismiss = state.record.dismiss)
            }
        }
        val reveal = if (draggingHeadingKey != null) null else state.motion.reveal?.takeIf { it.key == section.key }
        if (expanded || reveal != null) cardList(section, state, reveal)
    }
}

@Composable
private fun SectionHeading(
    section: CardHomeSection,
    state: CardHomeState,
    expanded: Boolean,
    joinTop: Boolean,
    joinBottom: Boolean,
    bucket: String,
    keys: List<String>,
) {
    val actions = state.actions
    val bot = section.bot
    val project = section.project
    val host = section.host
    val online = host.isOnline
    val hostName = (bot?.hostState ?: project?.hostState)?.name?.takeUnless { state.grouped }
    var menu by remember(section.key) { mutableStateOf(false) }
    var holding by remember(section.key) { mutableStateOf(false) }
    var record by rememberSaveable(section.key) { mutableStateOf(false) }
    val toggle = remember(section, state.motion, state.app, state.lists, state.folds, state.showAll, expanded, actions) {
        {
            if (section.rows.isNotEmpty()) {
                val visibleKeys = state.lists[section.key]?.visibleRowKeys(section.key, state.folds, state.showAll).orEmpty()
                state.motion.change(
                    key = section.key,
                    opening = !expanded,
                    animatedKeys = visibleKeys,
                    animateTail = true,
                    exitingRows = if (expanded) visibleKeys else null,
                ) {
                    state.app.setHomeFold(section.key, !expanded)
                }
            } else if (project != null) actions.openProject(project)
            else if (bot != null) actions.navigate(AppRoute.BotPage(host.id, bot.bot.id))
            Unit
        }
    }
    val showMenu = remember(section.key) { { menu = true } }
    val dismissMenu = remember(section.key) { { menu = false } }
    val onHoldChanged = remember(section.key) { { active: Boolean -> holding = active } }
    val drag = when {
        bot != null -> keys.size > 1 && when {
            bot.hostState.isPersonalBot(bot.bot.id) -> false
            section.pinnedBot -> state.grouped && online && bot.hostState.supportsSidebarPins
            else -> true
        }
        project?.project != null -> canDragProjectHeading(
            section = section,
            sort = state.sort,
            grouped = state.grouped,
            online = online,
            showComputerPlace = actions.showComputerPlace,
            bucketSize = keys.size,
        )
        else -> false
    }
    val onCommit = remember(bot, section.pinnedBot, actions, host, state.grouped, project) {
        { from: Int, to: Int, initial: List<String>, final: List<String> ->
            when {
                bot != null && section.pinnedBot -> {
                    val prefix = "card-bot:${host.id}/"
                    val ids = final.map { it.removePrefix(prefix) }.filter { it.isNotBlank() }
                    if (ids.isNotEmpty()) actions.movePinnedBots(host, ids)
                }
                bot != null -> {
                    actions.moveBot(initial[from].removePrefix("card-bot:"), initial[to].removePrefix("card-bot:"))
                }
                else -> {
                    actions.moveProject(
                        host, !state.grouped, project?.isPinned == true, from, to,
                        initial.map { it.removePrefix("project:") }, final.map { it.removePrefix("project:") },
                    )
                }
            }
        }
    }
    val onAccessibilityStep = remember(keys, section.key, onCommit) {
        { delta: Int ->
            val from = keys.indexOf(section.key)
            val to = from + delta
            if (from in keys.indices && to in keys.indices) {
                onCommit(from, to, keys, keys.toMutableList().apply { add(to, removeAt(from)) })
            }
        }
    }
    val headerInteractionSource = remember(section.key) { MutableInteractionSource() }
    val gesture = Modifier.inPlaceHoldDragProject(
        itemKey = section.key, groupKey = bucket, groupItemKeys = keys, dragEnabled = drag,
        reorderState = state.reorder, onTap = toggle, onLongPressMenu = showMenu, onCommit = onCommit,
        onAccessibilityStep = onAccessibilityStep, onDismissMenu = dismissMenu, onHoldChanged = onHoldChanged,
        collapsesSectionsOnDrag = true,
        applyLiftVisuals = false,
        interactionSource = headerInteractionSource,
        applyIndication = false,
    ).semantics(mergeDescendants = true) {
        role = Role.Button
        onClick { toggle(); true }
        onLongClick { showMenu(); true }
    }
    if (bot != null) {
        val scope = rememberCoroutineScope()
        val info = bot.bot
        val languageVersion = LocalLanguageVersion.current
        val detail = remember(section.running, section.waiting, section.count, languageVersion) {
            listOfNotNull(
                if (section.running > 0) YuyuStrings.tf("%lld running", section.running) else null,
                if (section.waiting > 0) YuyuStrings.tf("%lld need you", section.waiting) else null,
                YuyuStrings.tf("^[%lld chat](inflect: true) (Home)", section.count),
            ).joinToString(" · ")
        }
        var creating by remember { mutableStateOf(false) }
        val onBotAdd: (() -> Unit)? = remember(online, creating, host, info.id, actions, scope) {
            if (!online || creating) null else ({
                creating = true
                scope.launch {
                    try {
                        host.newBotChat(info.id)
                            .onSuccess { actions.navigate(AppRoute.BotChat(host.id, info.id, it.chatId)) }
                            .onFailure { host.reportActionError(it.message) }
                    } finally {
                        creating = false
                    }
                }
                Unit
            })
        }
        HomeBotHeader(
            info.name, info.agentId, avatar = { BotAvatarView(info.avatar, info.name, 42.dp, host = host, botId = info.id) },
            detail = homeCountLine(detail, section.running > 0, section.waiting > 0), hostName = hostName,
            expanded = expanded, onClick = toggle, gesture = gesture,
            pressInteractionSource = headerInteractionSource,
            onAdd = onBotAdd,
        )
        if (menu) actions.botMenu(bot, online, !holding, dismissMenu)
    } else if (project != null) {
        val folder = project.project
        val onProjectAdd: (() -> Unit)? = remember(online, folder?.missing, actions, project) {
            if (!online || folder?.missing == true) null else ({ actions.newSession(project) })
        }
        val onOpenRecord = remember(section.key) { { record = true } }
        val onDismissRecord = remember(section.key) { { record = false } }
        val onOpenTask = remember(host.id, actions, section.key) {
            { task: TaskSummary ->
                record = false
                actions.navigate(AppRoute.Task(TaskRef(host.id, task.id)))
            }
        }
        HomeFolderHeader(
            name = project.displayName, count = section.count, running = section.runningAt(state.nowMs), waiting = section.waiting,
            expanded = expanded, onClick = toggle, gesture = gesture, joinTop = joinTop, joinBottom = joinBottom,
            pinned = project.isPinned, hostName = hostName,
            pressInteractionSource = headerInteractionSource,
            onAdd = onProjectAdd,
            icon = {
                if (folder == null) DashedFolderMark(size = 30.dp)
                else ProjectIconMark(folder.icon, size = 30.dp, isRepository = folder.isRepository)
            },
            record = if (project.history.isEmpty()) null else ({ WorkflowRecordButton(project.history.size, onOpenRecord) }),
        )
        if (menu) actions.projectMenu(project, online, !holding, dismissMenu)
        if (record) WorkflowRecordSheet(
            project, onDismiss = onDismissRecord,
            onOpen = onOpenTask,
        )
    }
}

internal fun LazyListScope.cardRow(
    row: CardHomeRow,
    state: CardHomeState,
    pinned: Boolean = false,
    reveal: Modifier = Modifier,
    bottomPadding: Dp = 8.dp,
    dragSpec: CardRowDragSpec? = null,
) {
    item(row.key, contentType = "session") {
        CardHomeSession(
            row = row,
            state = state,
            pinned = pinned,
            modifier = cardPlacement(state).then(reveal).padding(bottom = bottomPadding),
            dragSpec = dragSpec,
        )
    }
}
