package com.anzhiyu.yuyucode.android.ui.board

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.SessionUiState
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.kit.model.BoardStatus
import com.anzhiyu.yuyucode.kit.model.SessionBoardWork
import com.anzhiyu.yuyucode.kit.model.sessionBoardWork
import kotlin.math.cos

@Composable
internal fun rememberBoardWork(
    ref: SessionRef,
    host: HostModel,
    lists: HostUiState,
    state: SessionUiState,
): SessionBoardWork {
    val current = state.ref == ref && host.id == ref.hostId && lists.id == ref.hostId &&
        !lists.isSessionArchived(ref.sessionId)
    val view = state.sessionView?.takeIf { current && it.id == ref.sessionId }
    val visual = lists.effectiveLinkVisual()
    val online = host.isOnline && visual == HostLinkVisual.Online
    val pending = lists.sessionListPending || host.sessionsPending
    val restarting = lists.isActivelyRestartingForUpdate()
    val closed = lists.closingReason != null
    val sessions = if (current) lists.sessions else emptyList()
    val swarm = view?.swarm
    return remember(
        ref, sessions, view?.background, swarm?.members, online, visual, lists.boardRoundPending,
        restarting, closed, pending, view != null, state.isThreadLive,
    ) {
        sessionBoardWork(
            ref.sessionId, sessions, view?.background.orEmpty(), online,
            hasSwarm = swarm != null, swarmMembers = swarm?.members.orEmpty(),
            connecting = visual == HostLinkVisual.Connecting || visual == HostLinkVisual.Reconnecting,
            awaitingRound = lists.boardRoundPending, restarting = restarting, closed = closed,
            sessionsPending = pending, sessionMatches = view != null, threadLive = state.isThreadLive,
        )
    }
}

internal fun SessionBoardWork.statusLabel(onBoard: Boolean = false): String = when (status) {
    BoardStatus.LIVE -> YuyuStrings.t("running")
    BoardStatus.UPDATING -> YuyuStrings.t("Updating…")
    BoardStatus.CONNECTING -> if (onBoard) YuyuStrings.t("Connecting…") else YuyuStrings.t("Connecting")
    BoardStatus.LOST -> if (onBoard) {
        if (YuyuStrings.isChinese()) "重新连接后会自动刷新看板" else "Reconnect to update the board"
    } else {
        if (YuyuStrings.isChinese()) "连接中断" else "Disconnected"
    }
}

internal fun SessionBoardWork.lastLabel(): String {
    val zh = YuyuStrings.isChinese()
    if (unnamed) return if (zh) "上次仍在运行" else "Previously running"
    return if (zh) "上次有 $lastCount 项运行中" else "Last running: $lastCount"
}

private fun taskLabel(tasks: Int, zh: Boolean) =
    if (zh) "$tasks 个后台任务" else CountForms.english("%lld background {task|tasks}", tasks)

private fun agentLabel(agents: Int, zh: Boolean) =
    if (zh) "$agents 个子智能体" else CountForms.english("%lld {sub-agent|sub-agents}", agents)

internal fun SessionBoardWork.unlistedLabel(): String? {
    val zh = YuyuStrings.isChinese()
    if (unnamed) return if (zh) "仍在后台运行" else "Still running in background"
    val tasks = taskCount - runningTasks.size
    val agents = agentCount - runningAgents.size
    val parts = buildList {
        if (tasks > 0) add(taskLabel(tasks, zh))
        if (agents > 0) add(agentLabel(agents, zh))
    }
    if (parts.isEmpty()) return null
    return (if (zh) "暂无明细 · " else "No details yet · ") + parts.joinToString(" · ")
}

@Composable
internal fun BoardWorkButton(work: SessionBoardWork, compact: Boolean, open: () -> Unit, modifier: Modifier = Modifier) {
    if (!work.hasWork) return
    val colors = Palette.colors
    val tasks = work.taskCount
    val agents = work.agentCount
    val zh = YuyuStrings.isChinese()
    val taskText = taskLabel(tasks, zh)
    val agentText = agentLabel(agents, zh)
    val status = work.statusLabel()
    val running = YuyuStrings.t("running")
    val label = listOfNotNull(
        YuyuStrings.t("Board"), if (work.live) running else "$status, ${work.lastLabel()}",
        taskText.takeIf { work.live && tasks > 0 }, agentText.takeIf { work.live && agents > 0 },
    ).joinToString(", ")
    BoxWithConstraints(modifier = modifier, contentAlignment = Alignment.Center) {
        val scale = LocalDensity.current.fontScale
        val width = maxWidth.value / scale
        val both = tasks > 0 && agents > 0
        val short = compact || width < (if (!both) 285 else if (zh) 344 else 398)
        val tiny = short && width < (if (both) 192 else 130)
        val style = YuyuType.facts.copy(
            fontSize = if (short) 13.sp else 14.sp, fontWeight = FontWeight.Medium, fontFeatureSettings = "tnum",
        )
        Box(
            modifier = Modifier.heightIn(min = 48.dp).clickable(onClick = open)
                .clearAndSetSemantics {
                    contentDescription = label
                    role = Role.Button
                    onClick { open(); true }
                },
            contentAlignment = Alignment.Center,
        ) {
            Row(
                modifier = Modifier.shadow(3.dp, CircleShape).background(colors.card, CircleShape)
                    .border(0.5.dp, colors.line, CircleShape)
                    .heightIn(min = if (short) 32.dp else 44.dp)
                    .padding(horizontal = if (tiny) 6.dp else if (short) 10.dp else 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(if (tiny) 3.dp else if (short) 6.dp else 8.dp),
            ) {
                if (!work.live) {
                    if (!short) Text(status, color = colors.ink3, style = style)
                    Text(work.lastLabel(), color = colors.ink, style = style)
                } else {
                    if (!tiny) RunningWave()
                    if (!short || work.unnamed) Text(running, style = style, color = colors.fox)
                    if (!short && !work.unnamed) {
                        Box(Modifier.size(1.dp, 14.dp).background(colors.line))
                    }
                    if (tasks > 0) {
                        if (!short || tiny) YuyuIconView(icon = YuyuIcon.Terminal, size = 16.dp, tint = colors.ink3)
                        val text = when {
                            tiny -> tasks.toString()
                            !short -> taskText
                            zh -> "后台 $tasks"
                            else -> "Tasks $tasks"
                        }
                        Text(text, style = style, color = colors.ink)
                    }
                    if (short && both) Box(Modifier.size(1.dp, 12.dp).background(colors.line))
                    if (agents > 0) {
                        if (!short || tiny) YuyuIconView(icon = YuyuIcon.Subagent, size = 16.dp, tint = colors.ink3)
                        val text = when {
                            tiny -> agents.toString()
                            !short -> agentText
                            zh -> "子智能体 $agents"
                            else -> "Agents $agents"
                        }
                        Text(text, style = style, color = colors.ink)
                    }
                }
                if (!tiny) YuyuIconView(icon = YuyuIcon.ChevronUp, size = 14.dp, tint = colors.ink3)
            }
        }
    }
}

@Composable
private fun RunningWave() {
    val ink = Palette.colors.fox
    val context = LocalContext.current
    val phase = if (remember(context) { isSystemAnimationEnabled(context) }) {
        rememberInfiniteTransition(label = "Running").animateFloat(
            0f, 6.2831855f, infiniteRepeatable(tween(2500, easing = LinearEasing)), label = "Wave",
        )
    } else null
    val heights = remember { floatArrayOf(.4f, .91f, .64f, .34f) }
    Canvas(Modifier.size(16.dp)) {
        heights.forEachIndexed { i, fraction ->
            val amplitude = if (phase == null) 1f else .76f + .24f * cos(phase.value + i)
            val x = size.width * (i + 0.5f) / 4
            val half = size.height * fraction * amplitude / 2
            drawLine(ink, Offset(x, center.y - half), Offset(x, center.y + half),
                strokeWidth = 2.dp.toPx(), cap = StrokeCap.Round)
        }
    }
}
