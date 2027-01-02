package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.resolveStepSessionRoute
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.home.EnsureExpandedTaskSessionsLoaded
import com.anzhiyu.yuyucode.android.ui.home.HomeChild
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.home.formatElapsedSince
import com.anzhiyu.yuyucode.android.ui.home.isWaitingUser
import com.anzhiyu.yuyucode.android.ui.home.isWorking
import com.anzhiyu.yuyucode.android.ui.swarm.SwarmMemberMark
import com.anzhiyu.yuyucode.android.ui.swarm.SwarmUiCoordinator
import com.anzhiyu.yuyucode.android.ui.workflow.stepNumber
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.homeCommand
import com.anzhiyu.yuyucode.kit.model.workflowStep
import com.anzhiyu.yuyucode.kit.model.deriveSwarmSidebarMembers
import java.time.LocalDate
import java.time.ZoneId

@Composable
internal fun CardHomeSession(
    row: CardHomeRow,
    state: CardHomeState,
    pinned: Boolean,
    modifier: Modifier,
    dragSpec: CardRowDragSpec? = null,
) {
    val node = row.node
    val subtitle = row.statusLine(state.nowMs, state.zone, state.today).withContext(
        (row.project?.displayName ?: row.bot?.bot?.name)?.takeIf { pinned },
        node.hostState.name.takeIf { pinned && !state.grouped },
    )
    val onSession = remember(state.actions, node.host.id) {
        { id: String -> state.actions.navigate(AppRoute.Session(SessionRef(node.host.id, id))) }
    }
    val onStep = remember(state.app, state.actions, node.host.id) {
        { child: HomeChild, sessionId: String ->
            val route = resolveStepSessionRoute(node.host.id, child.hostId, sessionId) { state.app.hostById(it) != null }
            if (route != null) {
                state.actions.navigate(route)
            } else {
                state.app.showToast(YuyuStrings.t("Target computer is not paired on this device."))
            }
        }
    }
    var batchExpanded by rememberSaveable(row.key) { mutableStateOf(false) }
    val isBatch = row.batch.isNotEmpty()
    val batchShowAll = isBatch && state.showAll[row.key] == true
    val onBatchTap: (() -> Unit)? = if (isBatch) ({ batchExpanded = !batchExpanded }) else null
    val onToggleBatchShowAll = remember(row.key, state.showAll) {
        {
            if (state.showAll[row.key] == true) state.showAll.remove(row.key)
            else state.showAll[row.key] = true
            Unit
        }
    }
    val onOpenBatchAll = remember(state.actions, row.route) { { state.actions.navigate(row.route) } }
    CardHomeControls(row, state, modifier, dragSpec = dragSpec, onPrimaryTap = onBatchTap) { onOpen, onLongClick, gesture ->
        CardSessionTree(
            node, row.title, subtitle, row.agent, row.waiting, row.running > 0, row.fresh,
            onOpen = onOpen, onLongClick = onLongClick, gesture = gesture,
            onSession = onSession,
            onStep = onStep,
            channel = row.channel, channelIcon = row.channelIcon, dispatchedBy = row.bot?.bot?.takeIf { row.chat == null },
            batch = isBatch,
            batchRows = row.batch,
            batchExpanded = batchExpanded,
            batchShowAll = batchShowAll,
            onToggleBatchShowAll = onToggleBatchShowAll,
            onOpenBatchAll = onOpenBatchAll,
            nowMs = state.nowMs,
            zone = state.zone, today = state.today,
        )
    }
}

@Composable
internal fun CardSessionTree(
    node: HomeNode,
    title: String,
    subtitle: HomeCardLine,
    agent: String,
    waiting: Int,
    running: Boolean,
    unread: Boolean,
    onOpen: () -> Unit,
    onSession: (String) -> Unit,
    modifier: Modifier = Modifier,
    onLongClick: (() -> Unit)? = null,
    gesture: Modifier? = null,
    channel: String? = null,
    dispatchedBy: BotView? = null,
    batch: Boolean = false,
    batchRows: List<CardHomeRow> = emptyList(),
    batchExpanded: Boolean = false,
    batchShowAll: Boolean = false,
    onToggleBatchShowAll: () -> Unit = {},
    onOpenBatchAll: () -> Unit = {},
    nowMs: Long = System.currentTimeMillis(),
    channelIcon: String? = null,
    onStep: (HomeChild, String) -> Unit = { _, id -> onSession(id) },
    zone: ZoneId = ZoneId.systemDefault(),
    today: LocalDate? = null,
) {
    val session = node.session
    val snapshot = session?.let { SwarmUiCoordinator.cachedSnapshot(node.host.id, it.id) }
    val members = remember(session, snapshot, node.subagents) {
        deriveSwarmSidebarMembers(
            hasSwarm = session?.swarm != null || snapshot != null,
            snapshot = snapshot,
            subagents = node.subagents,
        )
    }
    val run = node.task
    val steps = run?.steps.orEmpty()
    val offline = node.hostState.isAway(nowMs)
    // What a computer out of reach said last about a workflow at work may be long over.
    val unseen = run != null && offline
    val agents = remember(node.subagents, members) {
        node.subagents.filterNot { sub -> members.any { it.sessionId == sub.id } }
    }
    val tagTitle = when {
        batch || steps.isNotEmpty() -> null
        members.isNotEmpty() -> YuyuStrings.tf("^[%lld member](inflect: true) (Home)", members.size)
        node.children.isNotEmpty() -> YuyuStrings.tf("^[%lld sub-session](inflect: true)", node.children.size)
        else -> null
    }
    val colors = Palette.colors
    val tone = when {
        run != null && run.status == TaskStatus.RUNNING -> when {
            unseen -> HomeLineTone.Plain
            run.workflowStep?.state == StepState.ERROR -> HomeLineTone.Failed
            waiting > 0 || node.ownWaits -> HomeLineTone.Waiting
            else -> HomeLineTone.Strong
        }
        waiting > 0 -> HomeLineTone.Waiting
        running || run?.status == TaskStatus.DONE -> HomeLineTone.Strong
        node.waitsOnBackground -> HomeLineTone.Plain
        node.endedRun != null -> if (node.endedRun.status == TaskStatus.DONE) HomeLineTone.Strong else HomeLineTone.Plain
        !batch && node.stoppedReason != null -> HomeLineTone.Failed
        else -> HomeLineTone.Plain
    }
    var expanded by rememberSaveable(node.stableListKey) { mutableStateOf(false) }
    val unfolds = tagTitle != null || (!batch && steps.isNotEmpty() && !unseen && run?.status == TaskStatus.RUNNING)
    val open = expanded && unfolds
    val batchOpen = batch && batchRows.isNotEmpty() && batchExpanded
    EnsureExpandedTaskSessionsLoaded(node, expanded = open, online = node.host.isOnline)
    val hasAgents = !batch && agents.isNotEmpty()
    HomeSessionCard(
        title = title, subtitle = subtitle.text, agentId = agent, modifier = modifier,
        progress = subtitle.progress, spokenSubtitle = subtitle.spoken,
        inlineStep = run != null && unfolds && tagTitle == null,
        onClick = onOpen, onLongClick = onLongClick, gesture = gesture,
        waiting = if (unseen) 0 else waiting, running = running && !unseen,
        unread = if (open || batchOpen) node.ownUnread else unread,
        stacked = batch && !batchOpen,
        batchExpanded = if (batch && batchRows.isNotEmpty()) batchOpen else null,
        tone = tone, dimmed = offline,
        mark = {
            if (batch && dispatchedBy != null) {
                BotAvatarView(dispatchedBy.avatar, dispatchedBy.name, 40.dp)
            } else {
                HomeMarkTile(agent, channel, dispatchedBy?.avatar, dispatchedBy?.name.orEmpty(), run?.takeIf { steps.isNotEmpty() }, offline, channelIcon = channelIcon)
            }
        },
        tag = if (!unfolds && !hasAgents) null else ({
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (tagTitle != null) HomeCardTag(tagTitle, open) { expanded = !expanded }
                else if (run != null && unfolds) HomeStepTag(run.stepNumber, steps.size, open) { expanded = !expanded }
                if (hasAgents) AgentListTag(agents, onSession)
            }
        }),
        children = when {
            batchOpen -> ({
                HomeBatchChildren(
                    rows = batchRows,
                    showAll = batchShowAll,
                    nowMs = nowMs,
                    zone = zone,
                    today = today,
                    onSession = onSession,
                    onToggleShowAll = onToggleBatchShowAll,
                    onOpenAll = onOpenBatchAll,
                )
            })
            open -> ({
            fun child(item: HomeChild, step: TaskStepSummary? = item.step): String =
                step?.name ?: item.session?.displayTitle.orEmpty()

            @Composable
            fun render(item: HomeChild, last: Boolean) {
                val step = item.step
                val sid = item.sessionId
                val summary = item.session
                val status = when {
                    item.waits || (item.isLatestRound && step?.state == StepState.NEEDS_YOU) -> StepState.NEEDS_YOU
                    item.running -> StepState.RUNNING
                    item.failed -> StepState.ERROR
                    !item.isLatestRound -> null
                    else -> step?.state
                }
                val round = item.roundNumber ?: step?.rounds?.takeIf { it > 1 }
                ChildLine(
                    title = child(item), level = item.level, last = last,
                    onClick = sid?.takeIf { it.isNotBlank() }?.let { id ->
                        { if (step == null) onSession(id) else onStep(item, id) }
                    },
                    detail = if (round != null) YuyuStrings.tf("Round %lld", round)
                        else summary?.currentWorkText(),
                    status = status, unread = item.showsUnreadDot,
                    time = summary?.updatedAt?.let { formatCardTime(it, nowMs, zone, today) },
                ) {
                    val mark = item.agentId
                    when {
                        !mark.isNullOrBlank() -> AgentMark(mark, size = 17.dp)
                        step != null && status != StepState.NEEDS_YOU &&
                            status != StepState.DONE && status != StepState.ERROR ->
                            Spacer(Modifier.size(14.dp).border(1.5.dp, colors.lineStrong, CircleShape))
                        else -> YuyuIconView(YuyuIcon.User, size = 16.dp, tint = colors.ink3)
                    }
                }
            }
            val children = if (steps.isEmpty()) node.children else buildList {
                // Keep each round and its children together when filling in upcoming steps.
                val started = mutableMapOf<String?, MutableList<HomeChild>>()
                var after: String? = null
                for (child in node.children) {
                    if (child.step != null) after = child.step.id
                    started.getOrPut(after) { mutableListOf() }.add(child)
                }
                addAll(started[null].orEmpty())
                for (step in steps) {
                    val rounds = started[step.id]
                    if (rounds == null) add(HomeChild(step = step, hostId = step.hostId)) else addAll(rounds)
                }
            }
            children.forEachIndexed { index, item ->
                render(item, last = members.isEmpty() && index == children.lastIndex)
            }
            members.forEachIndexed { index, member ->
                ChildLine(
                    title = member.name, last = index == members.lastIndex,
                    status = when {
                        member.needsYou -> StepState.NEEDS_YOU
                        member.working -> StepState.RUNNING
                        else -> StepState.DONE
                    },
                    onClick = {
                        val sid = member.sessionId
                        if (sid != null) onSession(sid)
                        else if (session != null) {
                            SwarmUiCoordinator.setFocus(snapshot?.id ?: session.id, member.name)
                            onSession(session.id)
                        }
                    },
                ) { SwarmMemberMark(member.name, member.colorKey, size = 20.dp) }
            }
            })
            else -> null
        },
    )
}

@Composable
internal fun ChildLine(
    title: String,
    last: Boolean,
    status: StepState?,
    onClick: (() -> Unit)?,
    level: Int = 1,
    detail: String? = null,
    unread: Boolean = false,
    time: String? = null,
    mark: @Composable () -> Unit,
) {
    val colors = Palette.colors
    val rail = colors.lineStrong
    val inset = if (level > 1) 28.dp else 0.dp
    Row(
        Modifier.fillMaxWidth().heightIn(min = 42.dp)
            .then(if (onClick == null) Modifier else Modifier.clickable(role = Role.Button, onClick = onClick))
            .drawBehind {
                val x = 33.dp.toPx()
                val width = 1.5.dp.toPx()
                drawLine(rail, Offset(x, 0f), Offset(x, if (last) center.y else size.height), width)
                if (level > 1) drawLine(rail, Offset(x, center.y), Offset(x + inset.toPx(), center.y), width)
            }
            .padding(start = 20.dp + inset, end = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(26.dp).background(colors.card, CircleShape), contentAlignment = Alignment.Center) { mark() }
        Spacer(Modifier.width(19.dp))
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Text(
                title, Modifier.weight(1f, false), color = if (onClick != null) colors.ink else colors.ink3,
                fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            if (!detail.isNullOrBlank()) {
                Text(
                    homeCommand(detail), Modifier.padding(start = 7.dp).widthIn(max = 112.dp)
                        .clearAndSetSemantics { text = AnnotatedString(detail) }, fontSize = 13.sp,
                    color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Spacer(Modifier.width(6.dp))
        when (status) {
            StepState.DONE -> YuyuIconView(YuyuIcon.Check, size = 16.dp, tint = colors.success, contentDescription = YuyuStrings.t("Done"))
            StepState.RUNNING -> HomeCardStatus(0, true, false)
            StepState.NEEDS_YOU -> HomeCardStatus(1, false, false)
            StepState.ERROR -> Text(YuyuStrings.t("Failed"), fontSize = 13.sp, color = colors.danger)
            null -> if (unread) HomeCardStatus(0, false, true) else Text(time.orEmpty(), fontSize = 13.sp, color = colors.ink3)
            else -> Text(YuyuStrings.t("Not started"), color = colors.ink3, fontSize = 13.sp)
        }
    }
}

@Composable
private fun AgentListTag(agents: List<SessionSummary>, onSession: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    var finished by rememberSaveable { mutableStateOf(false) }
    val visible = agents.filter { it.isWorking || it.isWaitingUser || finished }
    Box {
        HomeCardTag(YuyuStrings.tf("%d sub-agents", agents.size), expanded) { expanded = !expanded }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            for (agent in visible.ifEmpty { agents }) {
                DropdownMenuItem(
                    text = { Text(agent.displayTitle, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                    leadingIcon = { HomeCardStatus(if (agent.isWaitingUser) 1 else 0, agent.isWorking, agent.isUnread) },
                    trailingIcon = { agent.turnStartedAt?.let { Text(formatElapsedSince(it)) } },
                    onClick = { expanded = false; onSession(agent.id) },
                )
            }
            if (agents.any { !it.isWorking && !it.isWaitingUser } && agents.any { it.isWorking || it.isWaitingUser }) {
                DropdownMenuItem(
                    text = { Text(YuyuStrings.t("Show finished")) },
                    trailingIcon = { if (finished) YuyuIconView(YuyuIcon.Check) },
                    onClick = { finished = !finished },
                )
            }
        }
    }
}
