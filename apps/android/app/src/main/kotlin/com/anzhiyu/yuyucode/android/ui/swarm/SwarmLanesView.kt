package com.anzhiyu.yuyucode.android.ui.swarm

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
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
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.ui.common.Dialog
import androidx.compose.ui.window.DialogProperties
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.AnnounceItemByItself
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerPauseScope
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.ModelWithOrigin
import com.anzhiyu.yuyucode.android.ui.common.answerPauseAlpha
import com.anzhiyu.yuyucode.android.ui.common.answersPaused
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.android.ui.requests.AskedAccessRows
import com.anzhiyu.yuyucode.android.ui.requests.PermissionDiffsSection
import com.anzhiyu.yuyucode.android.ui.requests.PermissionRequestDetails
import com.anzhiyu.yuyucode.android.ui.requests.RequestFolds
import com.anzhiyu.yuyucode.android.ui.requests.RequestFoldsScope
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.RequestCodePreviewBox
import com.anzhiyu.yuyucode.android.ui.requests.RequestReasonQuote
import com.anzhiyu.yuyucode.kit.model.SubagentNames
import com.anzhiyu.yuyucode.kit.model.SwarmLaneAgent
import com.anzhiyu.yuyucode.kit.model.SwarmLaneTask
import com.anzhiyu.yuyucode.kit.model.SwarmLaneTaskStatus
import com.anzhiyu.yuyucode.kit.model.SwarmLanesResult
import com.anzhiyu.yuyucode.kit.model.SwarmPendingApproval
import com.anzhiyu.yuyucode.kit.model.ToolContent
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.roundToInt

private val LANE_ROW_HEIGHT: Dp = 48.dp
private val BLOCK_VERTICAL_INSET: Dp = 10.dp
private val BLOCK_HEIGHT: Dp = LANE_ROW_HEIGHT - BLOCK_VERTICAL_INSET * 2 // 28.dp
private val BLOCK_CORNER_RADIUS: Dp = 6.dp
private val BLOCK_MIN_TITLE_WIDTH: Dp = 64.dp
private val BLOCK_MIN_VISUAL_WIDTH: Dp = 8.dp
private val PHONE_WIDTH_BREAKPOINT: Dp = 520.dp
private val WIDE_WIDTH_BREAKPOINT: Dp = 700.dp

private const val MINUTE_MS: Long = 60_000L

private enum class LanesWidthTier {
    /** `< 520 dp`: 48 dp mark-only left column. */
    Compact,
    /** `520 ..< 700 dp`: 200 dp name + model column, no state tag. */
    Medium,
    /** `>= 700 dp`: 200 dp name + model + state tag column. */
    Wide,
}

private enum class AgentLaneStatus {
    Running,
    NeedsYou,
    Idle,
}

/**
 * Member swim-lanes timeline card: header (`title`, `N running`, `N needs you` / `Done`, `Last Xm`),
 * responsive member column, time axis with `now` edge, dashed handoff Bezier curves, work stretch
 * blocks, and interactive task tooltip / inline approval popovers.
 */
@Composable
internal fun SwarmLanesCard(
    title: String,
    lanes: SwarmLanesResult,
    modelByMember: Map<String, SubagentNames>,
    spanMs: Long,
    focusedAgentId: String?,
    activeTaskId: String?,
    onSelectTask: (SwarmLaneTask?) -> Unit,
    onToggleFocusAgent: (String) -> Unit,
    onShowMessagesForAgent: (String) -> Unit,
    onDecideApproval: (SwarmPendingApproval, Boolean) -> Unit,
    modifier: Modifier = Modifier,
    maxLanesGridHeight: Dp = 320.dp,
) {
    val colors = Palette.colors
    val tokens = swarmVisualTokens()
    val density = LocalDensity.current
    val shape = RoundedCornerShape(10.dp)

    val windowEnd = lanes.now
    val windowStart = windowEnd - spanMs.coerceAtLeast(MINUTE_MS)
    val live = lanes.workingCount > 0 || lanes.needsYouCount > 0

    val tasksByAgent = remember(lanes.tasks) {
        lanes.tasks.groupBy { it.agentId.lowercase() }
    }
    val taskById = remember(lanes.tasks) {
        lanes.tasks.associateBy { it.id }
    }
    // Waiting blocks all extend to now. Keep concurrent requests on separate, tappable rows.
    val rows = remember(lanes.agents, tasksByAgent) {
        lanes.agents.flatMap { agent ->
            val tasks = tasksByAgent[agent.id.lowercase()].orEmpty()
            val (waiting, history) = tasks.partition { it.status == SwarmLaneTaskStatus.WAITING }
            listOf(agent to (history + waiting.take(1))) + waiting.drop(1).map { agent to listOf(it) }
        }
    }
    val rowByTaskId = remember(rows) {
        buildMap<String, Int> {
            rows.forEachIndexed { index, (_, tasks) -> tasks.forEach { put(it.id, index) } }
        }
    }
    val agentStatusById = remember(lanes.agents, tasksByAgent) {
        lanes.agents.associate { agent ->
            val agentTasks = tasksByAgent[agent.id.lowercase()].orEmpty()
            val status = when {
                agentTasks.any { it.status == SwarmLaneTaskStatus.WAITING } -> AgentLaneStatus.NeedsYou
                agentTasks.any { it.status == SwarmLaneTaskStatus.RUNNING } -> AgentLaneStatus.Running
                else -> AgentLaneStatus.Idle
            }
            agent.id.lowercase() to status
        }
    }

    val pulseTransition = rememberInfiniteTransition(label = "swarmLanesLive")
    val shimmerPhase by pulseTransition.animateFloat(
        initialValue = -0.35f,
        targetValue = 1.35f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1800, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "swarmShimmerPhase",
    )

    val activeTask = activeTaskId?.let { taskById[it] }
    val activeAgent = activeTask?.let { task ->
        lanes.agents.firstOrNull { it.id.equals(task.agentId, ignoreCase = true) }
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.card)
            .border(0.5.dp, colors.lineSubtle, shape),
    ) {
        val tier = when {
            maxWidth < PHONE_WIDTH_BREAKPOINT -> LanesWidthTier.Compact
            maxWidth < WIDE_WIDTH_BREAKPOINT -> LanesWidthTier.Medium
            else -> LanesWidthTier.Wide
        }
        val nameColWidth = when (tier) {
            LanesWidthTier.Compact -> 48.dp
            LanesWidthTier.Medium, LanesWidthTier.Wide -> 200.dp
        }
        val compactHeader = tier == LanesWidthTier.Compact

        val langVersion = LocalLanguageVersion.current
        val ticks = remember(spanMs) { computeTimelineTicks(spanMs) }
        val windowBadgeText = remember(spanMs, langVersion) {
            YuyuStrings.tf("Last %s", formatSpanWindow(spanMs))
        }

        Column(modifier = Modifier.fillMaxWidth()) {
            // Card Header
            SwarmLanesHeader(
                title = title,
                workingCount = lanes.workingCount,
                needsYouCount = lanes.needsYouCount,
                windowBadge = windowBadgeText,
                compact = compactHeader,
                tokens = tokens,
            )

            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            // Time Axis Row
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(26.dp)
                    .padding(end = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Spacer(modifier = Modifier.width(nameColWidth))
                BoxWithConstraints(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight(),
                ) {
                    val axisWidthPx = with(density) { maxWidth.toPx() }.coerceAtLeast(1f)
                    ticks.forEach { tick ->
                        val xPx = (tick.fraction * axisWidthPx).roundToInt()
                        Text(
                            text = tick.label,
                            style = YuyuType.tag.tabular.copy(fontSize = 10.5.sp),
                            color = colors.faint,
                            maxLines = 1,
                            modifier = Modifier
                                .align(Alignment.CenterStart)
                                .offset {
                                    // Keep leading tick flush-left and inner ticks subtly shifted so labels never clip.
                                    val shift = if (tick.fraction <= 0.02f) 2 else -12
                                    IntOffset((xPx + shift).coerceIn(0, (axisWidthPx - 56f).roundToInt().coerceAtLeast(0)), 0)
                                },
                        )
                    }
                    // Trailing "now" badge aligned at the right edge
                    Box(
                        modifier = Modifier
                            .align(Alignment.CenterEnd)
                            .clip(RoundedCornerShape(999.dp))
                            .background(if (live) tokens.nowBadgeBgLive else colors.subtle)
                            .padding(horizontal = 6.dp, vertical = 1.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("now"),
                            style = YuyuType.tag.copy(fontSize = 10.sp, fontWeight = FontWeight.Medium),
                            color = if (live) tokens.nowBadgeFgLive else colors.ink3,
                            maxLines = 1,
                        )
                    }
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            // Lanes Grid + Handoff Curves + Rows (scrolls only when member count exceeds viewport cap)
            val totalLanesHeight = LANE_ROW_HEIGHT * rows.size.coerceAtLeast(1)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = maxLanesGridHeight)
                    .verticalScroll(rememberScrollState()),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(totalLanesHeight),
                ) {
                // Background vertical tick lines + dashed handoff curves behind task blocks
                Row(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(end = 10.dp),
                ) {
                    Spacer(modifier = Modifier.width(nameColWidth))
                    Canvas(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight(),
                    ) {
                        val trackW = size.width.coerceAtLeast(1f)
                        val rowH = LANE_ROW_HEIGHT.toPx()
                        val gridStroke = 0.75.dp.toPx()
                        val gridDash = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 3.dp.toPx()))

                        // Vertical tick guide lines
                        for (tick in ticks) {
                            val x = tick.fraction * trackW
                            drawLine(
                                color = colors.lineSubtle,
                                start = Offset(x, 0f),
                                end = Offset(x, size.height),
                                strokeWidth = gridStroke,
                                pathEffect = gridDash,
                            )
                        }

                        // Solid "now" vertical right-edge line
                        drawLine(
                            color = if (live) tokens.nowLineLive else colors.line,
                            start = Offset(trackW - 0.5.dp.toPx(), 0f),
                            end = Offset(trackW - 0.5.dp.toPx(), size.height),
                            strokeWidth = 1.dp.toPx(),
                        )

                        // Handoff Bezier curves between source task end and target task start
                        val handoffDash = PathEffect.dashPathEffect(floatArrayOf(3.5.dp.toPx(), 3.dp.toPx()))
                        val handoffStrokePx = 1.25.dp.toPx()
                        val dotRadius = 2.2.dp.toPx()

                        for (task in lanes.tasks) {
                            if (task.handoffTo.isEmpty()) continue
                            val srcIdx = rowByTaskId[task.id] ?: continue
                            val srcEndTs = task.end ?: windowEnd
                            val srcFrac = ((srcEndTs - windowStart).toFloat() / spanMs.toFloat())
                            val y1 = srcIdx * rowH + rowH * 0.5f

                            for (targetId in task.handoffTo) {
                                val target = taskById[targetId] ?: continue
                                val dstIdx = rowByTaskId[target.id] ?: continue
                                val dstFrac = ((target.start - windowStart).toFloat() / spanMs.toFloat())
                                // Skip curves completely off-screen
                                if (srcFrac < -0.05f && dstFrac < -0.05f) continue
                                if (srcFrac > 1.05f && dstFrac > 1.05f) continue

                                val x1 = (srcFrac.coerceIn(0f, 1f)) * trackW
                                val x2 = (dstFrac.coerceIn(0f, 1f)) * trackW
                                val y2 = dstIdx * rowH + rowH * 0.5f

                                val dx = abs(x2 - x1)
                                val bend = maxOf(14.dp.toPx(), dx * 0.42f)
                                val cx1 = (x1 + bend).coerceAtMost(trackW)
                                val cx2 = (x2 - bend).coerceAtLeast(0f)

                                val relatedToFocus = focusedAgentId == null ||
                                    task.agentId.equals(focusedAgentId, ignoreCase = true) ||
                                    target.agentId.equals(focusedAgentId, ignoreCase = true)
                                val curveAlpha = when {
                                    focusedAgentId == null -> 0.42f
                                    relatedToFocus -> 0.68f
                                    else -> 0.14f
                                }
                                val strokeColor = tokens.handoffStroke.copy(alpha = curveAlpha)

                                val path = Path().apply {
                                    moveTo(x1, y1)
                                    cubicTo(cx1, y1, cx2, y2, x2, y2)
                                }
                                drawPath(
                                    path = path,
                                    color = strokeColor,
                                    style = Stroke(
                                        width = handoffStrokePx,
                                        cap = StrokeCap.Round,
                                        pathEffect = handoffDash,
                                    ),
                                )
                                drawCircle(
                                    color = strokeColor,
                                    radius = dotRadius,
                                    center = Offset(x2, y2),
                                )
                            }
                        }
                    }
                }

                // Foreground member rows + timeline blocks
                Column(modifier = Modifier.fillMaxSize()) {
                    rows.forEachIndexed { index, (agent, agentTasks) ->
                        val laneStatus = agentStatusById[agent.id.lowercase()] ?: AgentLaneStatus.Idle
                        val isFocusedOrAll = focusedAgentId == null ||
                            focusedAgentId.equals(agent.id, ignoreCase = true)
                        val rowAlpha = if (isFocusedOrAll) 1f else 0.4f

                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(LANE_ROW_HEIGHT)
                                .alpha(rowAlpha),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .padding(end = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                // Left member identity column
                                SwarmLaneAgentCell(
                                    agent = agent,
                                    model = modelByMember[swarmMemberKey(agent.name)],
                                    tier = tier,
                                    status = laneStatus,
                                    width = nameColWidth,
                                    tokens = tokens,
                                    onClick = { onToggleFocusAgent(agent.id) },
                                )

                                // Right timeline track with positioned blocks
                                BoxWithConstraints(
                                    modifier = Modifier
                                        .weight(1f)
                                        .fillMaxHeight()
                                        .clipToBounds(),
                                ) {
                                    val trackWidthPx = with(density) { maxWidth.toPx() }.coerceAtLeast(1f)
                                    val minWidthPx = with(density) { BLOCK_MIN_VISUAL_WIDTH.toPx() }

                                    agentTasks.forEach { task ->
                                        val taskEnd = task.end ?: windowEnd
                                        if (taskEnd < windowStart || task.start > windowEnd) return@forEach

                                        val startFrac = ((task.start - windowStart).toFloat() / spanMs.toFloat())
                                            .coerceIn(0f, 1f)
                                        val endFrac = ((taskEnd - windowStart).toFloat() / spanMs.toFloat())
                                            .coerceIn(0f, 1f)

                                        val leftPx = startFrac * trackWidthPx
                                        val rightPx = endFrac * trackWidthPx
                                        val rawWidthPx = (rightPx - leftPx).coerceAtLeast(minWidthPx)
                                        val clampedLeftPx = if (leftPx + rawWidthPx > trackWidthPx) {
                                            (trackWidthPx - rawWidthPx).coerceAtLeast(0f)
                                        } else {
                                            leftPx
                                        }
                                        val blockWidthDp = with(density) {
                                            rawWidthPx.coerceAtMost(trackWidthPx - clampedLeftPx).toDp()
                                        }

                                        SwarmLaneBlock(
                                            task = task,
                                            blockWidth = blockWidthDp,
                                            shimmerPhase = shimmerPhase,
                                            tokens = tokens,
                                            onClick = { onSelectTask(task) },
                                            modifier = Modifier
                                                .align(Alignment.CenterStart)
                                                .offset { IntOffset(clampedLeftPx.roundToInt(), 0) },
                                        )
                                    }
                                }
                            }

                            if (index < rows.lastIndex) {
                                HorizontalDivider(
                                    thickness = 0.5.dp,
                                    color = colors.lineSubtle,
                                    modifier = Modifier.align(Alignment.BottomCenter),
                                )
                            }
                        }
                    }
                }
            }
            }
        }
    }

    // Popover dialogs for tapped blocks (approval decision card OR inverted task tooltip card)
    if (activeTask != null && activeAgent != null) {
        if (activeTask.status == SwarmLaneTaskStatus.WAITING && activeTask.approval != null) {
            SwarmApprovalPopoverDialog(
                agent = activeAgent,
                task = activeTask,
                approval = activeTask.approval!!,
                tokens = tokens,
                onDismiss = { onSelectTask(null) },
                onApprove = {
                    onDecideApproval(activeTask.approval!!, true)
                    onSelectTask(null)
                },
                onReject = {
                    onDecideApproval(activeTask.approval!!, false)
                    onSelectTask(null)
                },
            )
        } else {
            SwarmTaskTooltipDialog(
                agent = activeAgent,
                task = activeTask,
                now = windowEnd,
                tokens = tokens,
                onDismiss = { onSelectTask(null) },
                onShowMessages = {
                    onSelectTask(null)
                    onShowMessagesForAgent(activeAgent.id)
                },
            )
        }
    }
}

@Composable
private fun SwarmLanesHeader(
    title: String,
    workingCount: Int,
    needsYouCount: Int,
    windowBadge: String,
    compact: Boolean,
    tokens: SwarmVisualTokens,
) {
    val colors = Palette.colors

    @Composable
    fun StatusSummary() {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (workingCount == 0 && needsYouCount == 0) {
                Text(
                    text = YuyuStrings.t("Done"),
                    style = YuyuType.tag.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                    maxLines = 1,
                )
            } else {
                if (workingCount > 0) {
                    Text(
                        text = YuyuStrings.tf("%d running (swarm)", workingCount),
                        style = YuyuType.tag.tabular.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        maxLines = 1,
                    )
                }
                if (needsYouCount > 0) {
                    Text(
                        text = formatSwarmNeedsYou(needsYouCount),
                        style = YuyuType.tag.tabular.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                        color = tokens.waitingFg,
                        maxLines = 1,
                    )
                }
            }
        }
    }

    @Composable
    fun WindowPill() {
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(colors.subtle)
                .padding(horizontal = 8.dp, vertical = 3.dp),
        ) {
            Text(
                text = windowBadge,
                style = YuyuType.tag.tabular.copy(fontSize = 11.sp, fontWeight = FontWeight.Medium),
                color = colors.ink3,
                maxLines = 1,
            )
        }
    }

    if (compact) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = title,
                    style = YuyuType.section.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                WindowPill()
            }
            StatusSummary()
        }
    } else {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = title,
                style = YuyuType.section.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            StatusSummary()
            WindowPill()
        }
    }
}

@Composable
private fun SwarmLaneAgentCell(
    agent: SwarmLaneAgent,
    model: SubagentNames?,
    tier: LanesWidthTier,
    status: AgentLaneStatus,
    width: Dp,
    tokens: SwarmVisualTokens,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    if (tier == LanesWidthTier.Compact) {
        Box(
            modifier = Modifier
                .width(width)
                .fillMaxHeight()
                .clickable(onClick = onClick)
                .semantics {
                    role = Role.Button
                    contentDescription = agent.name
                },
            contentAlignment = Alignment.Center,
        ) {
            SwarmMemberMark(
                name = agent.name,
                colorKey = agent.colorKey,
                size = 24.dp,
            )
        }
    } else {
        Row(
            modifier = Modifier
                .width(width)
                .fillMaxHeight()
                .clickable(onClick = onClick)
                .padding(start = 12.dp, end = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            SwarmMemberMark(
                name = agent.name,
                colorKey = agent.colorKey,
                size = 24.dp,
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(1.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = agent.name,
                        style = YuyuType.facts.copy(fontSize = 12.5.sp, fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    // State tag (`Idle` / `Needs you`) appears only in wide (>= 700dp) tier; hidden while running.
                    if (tier == LanesWidthTier.Wide && status != AgentLaneStatus.Running) {
                        val isNeeds = status == AgentLaneStatus.NeedsYou
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(4.dp))
                                .background(if (isNeeds) tokens.waitingBg else colors.subtle)
                                .padding(horizontal = 5.dp, vertical = 1.dp),
                        ) {
                            Text(
                                text = if (isNeeds) YuyuStrings.t("Needs you (swarm)") else YuyuStrings.t("Idle"),
                                style = YuyuType.tag.copy(fontSize = 9.5.sp, fontWeight = FontWeight.Medium),
                                color = if (isNeeds) tokens.waitingFg else colors.ink3,
                                maxLines = 1,
                            )
                        }
                    }
                }
                val modelName = model?.model
                val modelStyle = YuyuType.tag.copy(fontSize = 10.5.sp, fontWeight = FontWeight.Normal)
                if (modelName != null) {
                    ModelWithOrigin(
                        origin = model.origin,
                        name = modelName,
                        nameStyle = modelStyle.copy(fontWeight = FontWeight.Medium),
                        quietStyle = modelStyle,
                        quietColor = colors.ink3,
                        nameColor = colors.ink2,
                        effort = model.effort,
                    )
                } else if (!agent.model.isNullOrBlank()) {
                    // Keeps the line's place until the Coordinator's menus are read.
                    Text(text = "", style = modelStyle)
                }
            }
        }
    }
}

@Composable
private fun SwarmLaneBlock(
    task: SwarmLaneTask,
    blockWidth: Dp,
    shimmerPhase: Float,
    tokens: SwarmVisualTokens,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(BLOCK_CORNER_RADIUS)
    val showTitle = blockWidth >= BLOCK_MIN_TITLE_WIDTH

    val bgColor = when (task.status) {
        SwarmLaneTaskStatus.DONE -> tokens.doneBg
        SwarmLaneTaskStatus.RUNNING -> tokens.runningBg
        SwarmLaneTaskStatus.WAITING -> tokens.waitingBg
        SwarmLaneTaskStatus.FAILED -> tokens.failedBg
    }
    val borderColor = when (task.status) {
        SwarmLaneTaskStatus.DONE -> tokens.doneBorder
        SwarmLaneTaskStatus.RUNNING -> Color.Transparent
        SwarmLaneTaskStatus.WAITING -> tokens.waitingBorder
        SwarmLaneTaskStatus.FAILED -> tokens.failedBorder
    }
    val textColor = when (task.status) {
        SwarmLaneTaskStatus.DONE -> tokens.doneFg
        SwarmLaneTaskStatus.RUNNING -> tokens.runningFg
        SwarmLaneTaskStatus.WAITING -> tokens.waitingFg
        SwarmLaneTaskStatus.FAILED -> tokens.failedFg
    }

    Box(
        modifier = modifier
            .width(blockWidth)
            .height(BLOCK_HEIGHT)
            .clip(shape)
            .background(bgColor)
            .then(
                if (borderColor != Color.Transparent) {
                    Modifier.border(0.5.dp, borderColor, shape)
                } else {
                    Modifier
                },
            )
            .clickable(onClick = onClick)
            .semantics {
                role = Role.Button
                contentDescription = "${task.agentId}: ${task.title}"
            },
        contentAlignment = Alignment.CenterStart,
    ) {
        // Subtle animated shimmer sweep + 2dp right accent bar for RUNNING blocks
        if (task.status == SwarmLaneTaskStatus.RUNNING) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val band = size.width * 0.45f
                val center = shimmerPhase * size.width
                drawRect(
                    brush = Brush.horizontalGradient(
                        colors = listOf(Color.Transparent, tokens.runningShimmer, Color.Transparent),
                        startX = center - band,
                        endX = center + band,
                    ),
                )
            }
            Box(
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .width(2.dp)
                    .fillMaxHeight()
                    .background(tokens.runningAccent),
            )
        }

        if (task.status == SwarmLaneTaskStatus.WAITING) {
            // Waiting ("Needs you") block: title (if wide enough) + trailing orange "▲ Needs you" flag
            val showFullFlag = blockWidth >= 82.dp
            val showTitleWithFlag = blockWidth >= 140.dp
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (showTitleWithFlag) {
                    Text(
                        text = task.title,
                        style = YuyuType.tag.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium),
                        color = textColor,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .weight(1f)
                            .padding(start = 3.dp),
                    )
                } else {
                    Spacer(modifier = Modifier.weight(1f))
                }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(4.dp))
                        .background(tokens.waitingFlagBg)
                        .padding(horizontal = if (showFullFlag) 5.dp else 3.dp, vertical = 2.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (showFullFlag) "▲ ${YuyuStrings.t("Needs you (swarm)")}" else "▲",
                        style = YuyuType.tag.copy(fontSize = 9.5.sp, fontWeight = FontWeight.SemiBold),
                        color = tokens.waitingFlagInk,
                        maxLines = 1,
                    )
                }
            }
        } else if (showTitle) {
            Text(
                text = task.title,
                style = YuyuType.tag.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium),
                color = textColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        start = 7.dp,
                        end = if (task.status == SwarmLaneTaskStatus.RUNNING) 9.dp else 7.dp,
                    ),
            )
        }
    }
}

@Composable
private fun SwarmTaskTooltipDialog(
    agent: SwarmLaneAgent,
    task: SwarmLaneTask,
    now: Long,
    tokens: SwarmVisualTokens,
    onDismiss: () -> Unit,
    onShowMessages: () -> Unit,
) {
    val stateLabel = when (task.status) {
        SwarmLaneTaskStatus.DONE -> YuyuStrings.t("Done")
        SwarmLaneTaskStatus.RUNNING -> YuyuStrings.t("Running")
        SwarmLaneTaskStatus.WAITING -> YuyuStrings.t("Needs you (swarm)")
        SwarmLaneTaskStatus.FAILED -> YuyuStrings.t("Stalled")
    }
    val durationText = formatBlockDuration((task.end ?: now) - task.start)

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .clickable(onClick = onDismiss)
                .padding(horizontal = 24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .widthIn(min = 240.dp, max = 340.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(tokens.tooltipBg)
                    .border(0.5.dp, tokens.tooltipBorder, RoundedCornerShape(12.dp))
                    .clickable(enabled = false) {}
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    SwarmMemberMark(
                        name = agent.name,
                        colorKey = agent.colorKey,
                        size = 18.dp,
                    )
                    Text(
                        text = "${agent.name} · $stateLabel · $durationText",
                        style = YuyuType.tag.tabular.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium),
                        color = tokens.tooltipMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Text(
                    text = task.title,
                    style = YuyuType.facts.copy(fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold),
                    color = tokens.tooltipInk,
                )

                if (task.summary.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        task.summary.take(3).forEach { line ->
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.Top,
                            ) {
                                Text(
                                    text = "•",
                                    style = YuyuType.tag.copy(fontSize = 12.sp),
                                    color = tokens.tooltipMuted,
                                )
                                Text(
                                    text = line,
                                    style = YuyuType.tag.copy(fontSize = 12.sp, lineHeight = 16.sp),
                                    color = tokens.tooltipMuted,
                                )
                            }
                        }
                    }
                }

                Text(
                    text = YuyuStrings.t("Show messages"),
                    style = YuyuType.tag.copy(
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        textDecoration = TextDecoration.Underline,
                    ),
                    color = tokens.tooltipInk,
                    modifier = Modifier
                        .padding(top = 2.dp)
                        .clickable(onClick = onShowMessages),
                )
            }
        }
    }
}

/**
 * What the dialog of [task] shows, by the request it waits on: a block keeps its id while the entry
 * behind it moves on to another request, and the dialog then stays open.
 */
internal fun swarmAnswerable(task: SwarmLaneTask, approval: SwarmPendingApproval): AnswerableItem =
    AnswerableItem(id = approval.requestId ?: approval.entryId, group = task.id)

@Composable
private fun SwarmApprovalPopoverDialog(
    agent: SwarmLaneAgent,
    task: SwarmLaneTask,
    approval: SwarmPendingApproval,
    tokens: SwarmVisualTokens,
    onDismiss: () -> Unit,
    onApprove: () -> Unit,
    onReject: () -> Unit,
) {
    val colors = Palette.colors
    val presentation = remember(approval.permission) {
        approval.permission?.let(::buildPermissionRequestPresentation)
    }
    val title = presentation?.let { YuyuStrings.t(it.actionTagKey) } ?: approval.title.ifBlank { task.title }

    val pause = remember(task.id) { AnswerPause() }
    val shown = swarmAnswerable(task, approval)
    pause.show(item = shown, waiting = listOf(shown.id))
    val pauseView = pause.view()
    val folds = remember(shown.id) { RequestFolds() }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        AnnounceItemByItself(pauseView, title)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .clickable(onClick = onDismiss)
                .padding(24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .widthIn(min = 260.dp, max = 360.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.raised)
                    .border(1.dp, colors.line, RoundedCornerShape(14.dp))
                    .clickable(enabled = false) {}
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SwarmMemberMark(
                        name = agent.name,
                        colorKey = agent.colorKey,
                        size = 20.dp,
                    )
                    Text(
                        text = agent.name,
                        style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(tokens.waitingBg)
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Needs you (swarm)"),
                            style = YuyuType.tag.copy(fontSize = 10.5.sp, fontWeight = FontWeight.Medium),
                            color = tokens.waitingFg,
                            maxLines = 1,
                        )
                    }
                }

                RequestFoldsScope(folds) {
                // The words scroll on their own, so that the answers under them stay on the screen.
                Column(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (presentation != null) {
                        val permTool = approval.permission?.tool
                        val diffs = remember(permTool) { permTool?.content?.filterIsInstance<ToolContent.Diff>().orEmpty() }
                        val diffPaths = remember(diffs) { diffs.map { it.path }.toSet() }
                        Text(
                            text = title,
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                        )
                        PermissionDiffsSection(diffs = diffs, maxLines = 6)
                        PermissionRequestDetails(presentation = presentation, diffPaths = diffPaths)
                        if (permTool != null) AskedAccessRows(permTool)
                    } else {
                        val command = approval.command
                        val heading = if (command != null) approval.heading else approval.title.ifBlank { task.title }
                        if (heading != null) {
                            Text(
                                text = heading,
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold),
                                color = colors.ink,
                            )
                        }
                        if (command != null) RequestCodePreviewBox(text = command, maxLines = 6)
                        approval.ask?.takeIf { it.isNotBlank() }?.let { RequestReasonQuote(it) }
                    }
                }

                AnswerPauseScope(pauseView) {
                    val showingAll = approval.approveOptionId != null && folds.any
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 4.dp)
                            .dropsPausedTaps(pause),
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                    ) {
                        if (approval.rejectOptionId != null) {
                            Box(
                                modifier = Modifier
                                    .alpha(answerPauseAlpha())
                                    .heightIn(min = 34.dp)
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(colors.subtle)
                                    .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
                                    .clickable(enabled = !answersPaused(), onClick = onReject)
                                    .padding(horizontal = 14.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = YuyuStrings.t("Reject"),
                                    style = YuyuType.buttonSmall,
                                    color = colors.ink,
                                )
                            }
                        }
                        Box(
                            modifier = Modifier
                                .alpha(answerPauseAlpha())
                                .heightIn(min = 34.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(colors.control)
                                .clickable(enabled = !answersPaused()) {
                                    if (approval.approveOptionId != null && folds.interceptAllow(true)) return@clickable
                                    onApprove()
                                }
                                .padding(horizontal = 14.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                // Without the request itself there is nothing to approve here: the session has it.
                                text = YuyuStrings.t(
                                    when {
                                        approval.approveOptionId == null -> "Open session"
                                        showingAll -> "Show all"
                                        else -> "Approve"
                                    },
                                ),
                                style = YuyuType.buttonSmall,
                                color = colors.onFill,
                            )
                        }
                    }
                }
                }
            }
        }
    }
}

private data class TimelineTick(
    val fraction: Float,
    val label: String,
)

private fun computeTimelineTicks(spanMs: Long): List<TimelineTick> {
    val totalMin = maxOf(1, ceil(spanMs.toDouble() / MINUTE_MS.toDouble()).toInt())
    val stepMin = when {
        totalMin <= 10 -> 2
        totalMin <= 15 -> 3
        totalMin <= 25 -> 5
        totalMin <= 50 -> 10
        totalMin <= 80 -> 15
        else -> 30
    }
    val out = mutableListOf<TimelineTick>()
    var ago = (totalMin / stepMin) * stepMin
    while (ago > 0) {
        val frac = 1f - (ago.toFloat() * MINUTE_MS.toFloat() / spanMs.toFloat())
        if (frac in 0f..0.84f) {
            out.add(TimelineTick(fraction = frac, label = formatAgoTick(ago)))
        }
        ago -= stepMin
    }
    return out.sortedBy { it.fraction }
}

private fun formatAgoTick(minutesAgo: Int): String = when {
    minutesAgo >= 60 && minutesAgo % 60 == 0 -> "-${minutesAgo / 60}h"
    minutesAgo >= 60 -> "-${minutesAgo / 60}h${minutesAgo % 60}m"
    else -> "-${minutesAgo}m"
}

internal fun formatSpanWindow(spanMs: Long): String {
    val totalMin = maxOf(1, ceil(spanMs.toDouble() / MINUTE_MS.toDouble()).toInt())
    val hours = totalMin / 60
    val rem = totalMin % 60
    return when {
        hours == 0 -> "${totalMin}m"
        rem == 0 -> "${hours}h"
        else -> "${hours}h ${rem}m"
    }
}

private fun formatBlockDuration(durationMs: Long): String {
    val clamped = durationMs.coerceAtLeast(0L)
    val totalSec = clamped / 1000L
    if (totalSec < 60L) return "${maxOf(1L, totalSec)}s"
    val min = totalSec / 60L
    val sec = totalSec % 60L
    if (min < 60L) return if (sec == 0L) "${min}m" else "${min}m ${sec}s"
    val hrs = min / 60L
    val remMin = min % 60L
    return if (remMin == 0L) "${hrs}h" else "${hrs}h ${remMin}m"
}
