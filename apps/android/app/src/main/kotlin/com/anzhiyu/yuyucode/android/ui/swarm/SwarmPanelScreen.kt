package com.anzhiyu.yuyucode.android.ui.swarm

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.ModelMenus
import com.anzhiyu.yuyucode.android.app.RunsOn
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.names
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.main.RegisterTabletWorkbenchHeader
import com.anzhiyu.yuyucode.android.ui.main.SecondaryTopBar
import com.anzhiyu.yuyucode.kit.model.SubagentNames
import com.anzhiyu.yuyucode.kit.model.SubagentRan
import com.anzhiyu.yuyucode.kit.model.SwarmLaneTask
import com.anzhiyu.yuyucode.kit.model.SwarmLaneTaskStatus
import com.anzhiyu.yuyucode.kit.model.SwarmMember
import com.anzhiyu.yuyucode.kit.model.computeSwarmTimelineSpan
import com.anzhiyu.yuyucode.kit.model.deriveSwarmBoardMessages
import com.anzhiyu.yuyucode.kit.model.deriveSwarmLanes
import java.util.Locale

private const val DONE_FREEZE_PAD_MS: Long = 2L * 60_000L
private val WIDE_PANEL_BREAKPOINT = 700.dp
private val WIDE_BOARD_MAX_WIDTH = 880.dp

internal fun SwarmApprovalOpenRequest.target(tasks: List<SwarmLaneTask>): SwarmLaneTask? {
    val waiting = tasks.filter { it.status == SwarmLaneTaskStatus.WAITING && it.approval?.sessionId == sessionId }
    if (!entryId.isNullOrBlank() && entryId != "pending") {
        return waiting.firstOrNull { it.approval?.entryId == entryId }
    }
    return waiting.firstOrNull { it.approval?.entryId != "pending" } ?: waiting.firstOrNull()
}

/** The key of a member in a map of them: its name in any case. */
internal fun swarmMemberKey(name: String): String = name.trim().lowercase(Locale.ROOT)

/** What each member runs on, named by the menus of the Coordinator's session; empty until those are read. */
@Composable
private fun rememberMemberModels(
    host: HostModel,
    sessionId: String,
    coordinatorId: String?,
    members: List<SwarmMember>?,
): Map<String, SubagentNames> {
    val hostState by host.state.collectAsState()
    val open by host.sessionModel(sessionId).state.collectAsState()
    // The Coordinator can change its model provider while the panel is open beside it.
    val coordinator = open.sessionView.takeIf { sessionId == coordinatorId }
    var menus by remember(host, coordinatorId) {
        mutableStateOf(coordinatorId?.let(host.subagentReads::openMenus))
    }
    LaunchedEffect(host, coordinatorId, coordinator?.provider, coordinator?.config) {
        if (coordinatorId == null) return@LaunchedEffect
        val agentId = hostState.session(coordinatorId)?.agentId.orEmpty()
        menus = runCatching { host.subagentReads.menusFrom(coordinatorId, agentId) }.getOrDefault(ModelMenus(agentId))
    }
    return remember(members, menus, hostState.agents, hostState.providers, hostState.agentProviders) {
        val read = menus ?: return@remember emptyMap()
        members.orEmpty().associate { member ->
            val ran = SubagentRan(member.model?.trim()?.ifEmpty { null })
            swarmMemberKey(member.name) to hostState.names(RunsOn(read, ran))
        }
    }
}

/**
 * Unified Swarm panel: member swim lanes on top, shared collaboration message board below.
 * Shares member focus state between lanes and board via [SwarmUiCoordinator], adapts column
 * layout and time window to width (`< 520 dp`, `520 ..< 700 dp`, `>= 700 dp`), and handles
 * inline approval requests via Kettu's existing permission response pipeline.
 */
@Composable
fun SwarmPanelScreen(
    app: AppModel,
    host: HostModel,
    sessionRef: SessionRef,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    embedded: Boolean = false,
) {
    val colors = Palette.colors
    val ctx = rememberSwarmContext(app = app, host = host, sessionId = sessionRef.sessionId)
    val snapshot = ctx.snapshot
    val swarmId = ctx.swarmId
    val focusedAgentId = SwarmUiCoordinator.focusOf(swarmId)

    var tickNow by remember(swarmId) { mutableLongStateOf(System.currentTimeMillis() - ctx.clockOffsetMs) }
    var activeTaskId by remember(swarmId) { mutableStateOf<String?>(null) }

    // Probe whether any open work stretch (running, waiting approval, or unclosed stall) exists.
    val baseLanes = remember(snapshot, ctx.approvals, ctx.memberTurnStartedAt) {
        snapshot?.let {
            deriveSwarmLanes(
                snapshot = it,
                pendingApprovals = ctx.approvals,
                now = System.currentTimeMillis() - ctx.clockOffsetMs,
                memberTurnStartedAt = ctx.memberTurnStartedAt,
            )
        }
    }
    val hasOpenBlock = remember(baseLanes) {
        baseLanes != null && (
            baseLanes.workingCount > 0 ||
                baseLanes.needsYouCount > 0 ||
                baseLanes.tasks.any { it.end == null }
            )
    }

    val clockOffsetMs by rememberUpdatedState(ctx.clockOffsetMs)

    // Tick at 1s cadence only while live work, pending approvals, or an open stall is active.
    LaunchedEffect(swarmId, hasOpenBlock) {
        if (!hasOpenBlock) return@LaunchedEffect
        while (isActive) {
            tickNow = System.currentTimeMillis() - clockOffsetMs
            delay(1000L)
        }
    }

    val effectiveNow = remember(baseLanes, hasOpenBlock, tickNow) {
        when {
            baseLanes == null -> tickNow
            hasOpenBlock -> tickNow
            else -> minOf(tickNow, baseLanes.latestActivityAt + DONE_FREEZE_PAD_MS)
        }
    }

    val lanes = remember(snapshot, ctx.approvals, ctx.memberTurnStartedAt, effectiveNow) {
        snapshot?.let {
            deriveSwarmLanes(
                snapshot = it,
                pendingApprovals = ctx.approvals,
                now = effectiveNow,
                memberTurnStartedAt = ctx.memberTurnStartedAt,
            )
        }
    }

    val boardMessages = remember(snapshot, ctx.approvals) {
        snapshot?.let { deriveSwarmBoardMessages(it, ctx.approvals) } ?: emptyList()
    }

    val modelByMember = rememberMemberModels(host, sessionRef.sessionId, ctx.coordinatorSessionId, snapshot?.members)

    // Consume one-shot approval open requests emitted by the thread's `Open` button.
    val openReq = SwarmUiCoordinator.approvalOpenRequest
    LaunchedEffect(openReq?.nonce, lanes?.tasks, ctx.loading, swarmId, ctx.coordinatorSessionId) {
        if (openReq == null) return@LaunchedEffect
        val matchesSwarm = openReq.swarmId == swarmId || openReq.swarmId == ctx.coordinatorSessionId
        if (!matchesSwarm) return@LaunchedEffect

        val tasks = lanes?.tasks.orEmpty()
        val target = openReq.target(tasks)
        if (target == null && (ctx.loading || tasks.any {
                it.approval?.sessionId == openReq.sessionId && it.approval?.entryId == "pending"
            })
        ) return@LaunchedEffect
        activeTaskId = target?.id
        SwarmUiCoordinator.clearApprovalOpen(openReq.nonce)
    }

    // Clear popover if the referenced task vanished (e.g. approval settled remotely).
    LaunchedEffect(lanes?.tasks, activeTaskId) {
        val currentId = activeTaskId ?: return@LaunchedEffect
        val currentTasks = lanes?.tasks ?: return@LaunchedEffect
        if (currentTasks.none { it.id == currentId }) {
            activeTaskId = null
        }
    }

    val panelTitle = snapshot?.title?.takeIf { it.isNotBlank() }
        ?: ctx.badge?.title?.takeIf { it.isNotBlank() }
        ?: YuyuStrings.t("Untitled Swarm")

    RegisterTabletWorkbenchHeader(
        enabled = embedded,
        subtitle = panelTitle.takeIf { it.isNotBlank() },
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .then(if (embedded) Modifier else Modifier.navigationBarsPadding()),
    ) {
        if (!embedded) {
            SecondaryTopBar(
                title = YuyuStrings.t("Swarm"),
                subtitle = panelTitle,
                onBack = onBack,
            )
        }

        when {
            snapshot == null && ctx.loading -> {
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = YuyuStrings.t("Syncing Swarm state…"),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }
            snapshot == null || lanes == null -> {
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = YuyuStrings.t("No Swarm is active in this session."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }
            else -> {
                val live = lanes.workingCount > 0 || lanes.needsYouCount > 0
                BoxWithConstraints(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                ) {
                    val wide = maxWidth >= WIDE_PANEL_BREAKPOINT
                    val maxLanesGridHeight = (maxHeight * 0.48f).coerceAtLeast(144.dp)
                    val spanMs = remember(lanes.startedAt, lanes.now, wide) {
                        computeSwarmTimelineSpan(lanes = lanes, wide = wide)
                    }
                    val horizontalPad = if (wide) 16.dp else 12.dp

                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(horizontal = horizontalPad, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SwarmLanesCard(
                            title = panelTitle,
                            lanes = lanes,
                            modelByMember = modelByMember,
                            spanMs = spanMs,
                            focusedAgentId = focusedAgentId,
                            activeTaskId = activeTaskId,
                            maxLanesGridHeight = maxLanesGridHeight,
                            onSelectTask = { task -> activeTaskId = task?.id },
                            onToggleFocusAgent = { agentId ->
                                val next = if (focusedAgentId.equals(agentId, ignoreCase = true)) null else agentId
                                SwarmUiCoordinator.setFocus(swarmId, next)
                            },
                            onShowMessagesForAgent = { agentId ->
                                SwarmUiCoordinator.setFocus(swarmId, agentId)
                            },
                            onDecideApproval = { approval, approve ->
                                answerSwarmApproval(
                                    app = app,
                                    host = host,
                                    approval = approval,
                                    approve = approve,
                                    onOpenMemberFallback = {
                                        onNavigate(
                                            AppRoute.Session(
                                                SessionRef(hostId = host.id, sessionId = approval.sessionId),
                                            ),
                                        )
                                    },
                                )
                            },
                        )

                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth(),
                            contentAlignment = Alignment.TopCenter,
                        ) {
                            SwarmBoardSection(
                                app = app,
                                agents = lanes.agents,
                                messages = boardMessages,
                                modelByMember = modelByMember,
                                focusedAgentId = focusedAgentId,
                                live = live,
                                onSelectFocus = { next -> SwarmUiCoordinator.setFocus(swarmId, next) },
                                modifier = if (wide) {
                                    Modifier.widthIn(max = WIDE_BOARD_MAX_WIDTH)
                                } else {
                                    Modifier.fillMaxWidth()
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}
