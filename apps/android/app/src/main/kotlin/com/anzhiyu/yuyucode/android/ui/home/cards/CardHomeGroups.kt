package com.anzhiyu.yuyucode.android.ui.home.cards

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
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.DashedFolderMark
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.home.inPlaceHoldDragProject
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import kotlinx.coroutines.launch

private fun CardHomeSection.bucket(): String = when {
    pinnedBot -> "pinned-bots"
    bot != null -> if (bot.hostState.isPersonalBot(bot.bot.id)) "personal" else "bots"
    project?.project == null -> "scratch"
    project.isPinnedGlobally -> "global-pins"
    project.isPinned -> "pinned"
    else -> "projects"
}

internal fun LazyListScope.cardSections(sections: List<CardHomeSection>, state: CardHomeState, parent: String) {
    val ordered = sections.groupBy { it.bucket() }.flatMap { (bucket, rows) ->
        state.reorder.orderedForGroup("$parent:$bucket", rows) { it.key }
    }
    val keys = ordered.groupBy { it.bucket() }.mapValues { (_, rows) -> rows.map { it.key } }
    fun open(section: CardHomeSection?): Boolean {
        if (section == null || section.rows.isEmpty() || state.reorder.draggingItemKey != null) return false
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
            Box(cardPlacement(state).padding(horizontal = 12.dp).padding(bottom = if (expanded || joinBottom) 0.dp else 8.dp)) {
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
        val reveal = state.motion.reveal?.takeIf { it.key == section.key }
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
    var record by rememberSaveable(section.key) { mutableStateOf(false) }
    val toggle = {
        if (section.rows.isNotEmpty()) state.motion.change(section.key, !expanded) {
            state.app.setHomeFold(section.key, !expanded)
        }
        else if (project != null) actions.openProject(project)
        else if (bot != null) actions.navigate(AppRoute.BotPage(host.id, bot.bot.id))
        Unit
    }
    val showMenu = { if (bot != null) actions.peek(bot) else menu = true }
    val drag = keys.size > 1 && when {
        bot != null -> !section.pinnedBot && !bot.hostState.isPersonalBot(bot.bot.id)
        project?.project != null -> state.sort == HomeProjectSort.CUSTOM &&
            (!project.isPinned || (actions.showComputerPlace && project.isPinnedOnComputer)) &&
            (!state.grouped || (online && project.project.canMove))
        else -> false
    }
    fun move(from: Int, to: Int, initial: List<String>, final: List<String>) {
        if (bot != null) {
            actions.moveBot(initial[from].removePrefix("card-bot:"), initial[to].removePrefix("card-bot:"))
        } else {
            actions.moveProject(
                host, !state.grouped, project?.isPinned == true, from, to,
                initial.map { it.removePrefix("project:") }, final.map { it.removePrefix("project:") },
            )
        }
    }
    val gesture = Modifier.inPlaceHoldDragProject(
        itemKey = section.key, groupKey = bucket, groupItemKeys = keys, dragEnabled = drag,
        reorderState = state.reorder, onTap = toggle, onLongPressMenu = showMenu, onCommit = ::move,
        onAccessibilityStep = { delta ->
            val from = keys.indexOf(section.key)
            val to = from + delta
            if (from in keys.indices && to in keys.indices) {
                move(from, to, keys, keys.toMutableList().apply { add(to, removeAt(from)) })
            }
        },
    ).semantics(mergeDescendants = true) {
        role = Role.Button
        onClick { toggle(); true }
        onLongClick { showMenu(); true }
    }
    if (bot != null) {
        val scope = rememberCoroutineScope()
        val info = bot.bot
        val detail = listOfNotNull(
            if (section.running > 0) YuyuStrings.tf("%lld running", section.running) else null,
            if (section.waiting > 0) YuyuStrings.tf("%lld need you", section.waiting) else null,
            YuyuStrings.tf("^[%lld chat](inflect: true) (Home)", section.count),
        ).joinToString(" · ")
        var creating by remember { mutableStateOf(false) }
        HomeBotHeader(
            info.name, info.agentId, avatar = { BotAvatarView(info.avatar, info.name, 42.dp, host = host, botId = info.id) },
            detail = homeCountLine(detail, section.running > 0, section.waiting > 0), hostName = hostName,
            expanded = expanded, onClick = toggle, gesture = gesture,
            onAdd = if (!online || creating) null else ({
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
            }),
        )
    } else if (project != null) {
        val folder = project.project
        HomeFolderHeader(
            name = project.displayName, count = section.count, running = section.runningAt(state.nowMs), waiting = section.waiting,
            expanded = expanded, onClick = toggle, gesture = gesture, joinTop = joinTop, joinBottom = joinBottom,
            pinned = project.isPinned, hostName = hostName,
            onAdd = if (!online || folder?.missing == true) null else ({ actions.newSession(project) }),
            icon = {
                if (folder == null) DashedFolderMark(size = 30.dp)
                else ProjectIconMark(folder.icon, size = 30.dp, isRepository = folder.isRepository)
            },
            record = if (project.history.isEmpty()) null else ({ WorkflowRecordButton(project.history.size) { record = true } }),
        )
        if (menu) actions.projectMenu(project, online) { menu = false }
        if (record) WorkflowRecordSheet(
            project, onDismiss = { record = false },
            onOpen = {
                record = false
                actions.navigate(AppRoute.Task(TaskRef(host.id, it.id)))
            },
        )
    }
}

internal fun LazyListScope.cardRow(row: CardHomeRow, state: CardHomeState, pinned: Boolean = false, reveal: Modifier = Modifier) {
    item(row.key, contentType = "session") {
        CardHomeSession(row, state, pinned, cardPlacement(state).then(reveal).padding(bottom = 8.dp))
    }
}
